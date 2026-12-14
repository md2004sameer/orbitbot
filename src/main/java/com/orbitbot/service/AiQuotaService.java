package com.orbitbot.service;

import static com.orbitbot.exception.AiQuotaExceededException.Reason.*;

import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import com.orbitbot.config.AiQuotaProperties;
import com.orbitbot.config.AiQuotaProperties.Limits;
import com.orbitbot.dto.AiTokenUsage;
import com.orbitbot.dto.AiUsageResponse;
import com.orbitbot.exception.AiQuotaExceededException;
import com.orbitbot.model.AiDailyUsage;
import com.orbitbot.model.AiDailyUsage.Subject;
import com.orbitbot.model.AiDailyUsage.SubjectType;
import com.orbitbot.model.AiUsageLog;
import com.orbitbot.model.AiUsageLog.Status;
import com.orbitbot.repository.AiDailyUsageRepository;
import com.orbitbot.repository.AiUsageLogRepository;

@Service
public class AiQuotaService {
    private static final int RESERVATION_LEASE_MINUTES = 5;

    private final AiQuotaProperties properties;
    private final AiDailyUsageRepository dailyUsage;
    private final AiUsageLogRepository logs;

    public AiQuotaService(AiQuotaProperties properties, AiDailyUsageRepository dailyUsage, AiUsageLogRepository logs) {
        this.properties = properties;
        this.dailyUsage = dailyUsage;
        this.logs = logs;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public AiUsageLog reserve(Subject subject, String guestIpId, UUID requestId,
            String documentId, String model, int estimatedInputTokens) {
        return reserve(subject, guestIpId, requestId, documentId, model, estimatedInputTokens, false);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public AiUsageLog reserve(Subject subject, String guestIpId, UUID requestId,
            String documentId, String model, int estimatedInputTokens, boolean autocomplete) {
        if (estimatedInputTokens > properties.maxInputTokens()) {
            throw new AiQuotaExceededException(INPUT_TOO_LARGE,
                    "This request exceeds the AI input limit. Use a shorter document or conversation.", null);
        }
        int outputLimit = properties.outputLimit(autocomplete);
        int reservedTokens = estimatedInputTokens + outputLimit;
        BigDecimal reservedCost = properties.estimatedCost(estimatedInputTokens, outputLimit);

        dailyUsage.lockQuotas();
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        if (logs.exists(requestId)) {
            throw new AiQuotaExceededException(DUPLICATE_REQUEST, "This AI request was already submitted.", null);
        }

        List<Subject> limitedSubjects = subjects(subject, guestIpId);
        for (Subject limited : limitedSubjects) {
            checkLimits(limited, reservedTokens, now);
        }
        if (autocomplete) {
            if (remainingCompletions(subject, now) <= 0) {
                throw new AiQuotaExceededException(DAILY_REQUEST_LIMIT,
                        "Autocomplete is paused until 00:00 UTC.", nextReset(now));
            }
            // Only count attempts here. Normal subject and global rows handle token settlement.
            dailyUsage.reserve(completionCounter(subject), now.toLocalDate(), now, 0, BigDecimal.ZERO);
        }
        AiDailyUsage global = dailyUsage.find(AiDailyUsage.GLOBAL, now.toLocalDate());
        if (global.costUsed().add(global.costReserved()).add(reservedCost).compareTo(properties.dailyBudgetUsd()) > 0) {
            throw new AiQuotaExceededException(GLOBAL_BUDGET,
                    "OrbitBot has reached its daily AI budget. Try again after 00:00 UTC.", nextReset(now));
        }

        AiUsageLog reservation = new AiUsageLog(requestId, subject, guestIpId, documentId, model,
                now.toLocalDate(), reservedTokens, reservedCost, now, now.plusMinutes(RESERVATION_LEASE_MINUTES));
        for (Subject limited : limitedSubjects) {
            dailyUsage.reserve(limited, reservation.usageDate(), now, reservedTokens, BigDecimal.ZERO);
        }
        dailyUsage.reserve(AiDailyUsage.GLOBAL, reservation.usageDate(), now, reservedTokens, reservedCost);
        logs.insert(reservation);
        return reservation;
    }

    private void checkLimits(Subject subject, int reservedTokens, OffsetDateTime now) {
        Limits limits = limitsFor(subject);
        AiDailyUsage usage = dailyUsage.find(subject, now.toLocalDate());
        if (usage.requestCount() >= limits.dailyRequests()) {
            throw new AiQuotaExceededException(DAILY_REQUEST_LIMIT,
                    "Your daily AI request limit has been reached. It resets at 00:00 UTC.", nextReset(now));
        }
        if (limits.dailyTokens() - usage.tokensUsed() - usage.tokensReserved() < reservedTokens) {
            throw new AiQuotaExceededException(DAILY_TOKEN_LIMIT,
                    "This request exceeds your remaining daily AI tokens. Try a shorter request or wait until 00:00 UTC.",
                    nextReset(now));
        }
        var recent = logs.recentRequests(subject, now.minusMinutes(1));
        if (recent.count() >= limits.requestsPerMinute()) {
            throw new AiQuotaExceededException(RATE_LIMIT,
                    "Too many AI requests in the last minute. Try again shortly.", recent.first().plusMinutes(1));
        }
        var active = logs.activeRequests(subject, now);
        if (active.count() >= limits.concurrentRequests()) {
            throw new AiQuotaExceededException(CONCURRENCY_LIMIT,
                    "An AI request is already in progress. Try again shortly.", null);
        }
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void complete(AiUsageLog reservation, Status status, AiTokenUsage usage, boolean releaseActiveSlot) {
        dailyUsage.lockQuotas();
        if (status == Status.UNKNOWN) {
            logs.finish(reservation.requestId(), status, null, null, releaseActiveSlot);
            return;
        }

        long usedTokens = usage == null ? 0 : usage.totalTokens();
        BigDecimal cost = usage == null ? BigDecimal.ZERO
                : properties.estimatedCost(usage.inputTokens(), usage.outputTokens());
        if (!logs.finish(reservation.requestId(), status, usage, cost, true)) return;

        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        for (Subject subject : subjects(reservation.subject(), reservation.guestIpId())) {
            dailyUsage.settle(subject, reservation.usageDate(), now, reservation.reservedTokens(),
                    usedTokens, BigDecimal.ZERO, BigDecimal.ZERO);
        }
        dailyUsage.settle(AiDailyUsage.GLOBAL, reservation.usageDate(), now, reservation.reservedTokens(),
                usedTokens, reservation.reservedCost(), cost);
    }

    @Scheduled(fixedDelay = 60_000)
    public void reconcileStaleReservations() {
        // When billing is uncertain, the full reservation remains charged against its original UTC day.
        // Releasing the expired active slot lets the caller retry without refunding unverified usage.
        logs.expireActiveSlots(OffsetDateTime.now(ZoneOffset.UTC));
    }

    public AiUsageResponse usage(Subject subject, String guestIpId) {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        Limits limits = limitsFor(subject);
        int remainingRequests = limits.dailyRequests();
        long remainingTokens = limits.dailyTokens();
        for (Subject limited : subjects(subject, guestIpId)) {
            AiDailyUsage usage = dailyUsage.find(limited, now.toLocalDate());
            Limits subjectLimits = limitsFor(limited);
            remainingRequests = Math.min(remainingRequests, subjectLimits.dailyRequests() - usage.requestCount());
            remainingTokens = Math.min(remainingTokens,
                    subjectLimits.dailyTokens() - usage.tokensUsed() - usage.tokensReserved());
        }
        return new AiUsageResponse(subject.type() == SubjectType.GUEST ? "guest" : "registered",
                limits.dailyRequests(), Math.max(0, remainingRequests), limits.dailyTokens(),
                Math.max(0, remainingTokens), nextReset(now).toInstant(),
                Math.max(0, Math.min(remainingRequests, remainingCompletions(subject, now))));
    }

    private Subject completionCounter(Subject subject) {
        return new Subject(SubjectType.AUTOCOMPLETE, subject.type().name() + "-" + subject.id());
    }

    private int remainingCompletions(Subject subject, OffsetDateTime now) {
        int limit = Math.max(1, limitsFor(subject).dailyRequests() / 5);
        return limit - dailyUsage.find(completionCounter(subject), now.toLocalDate()).requestCount();
    }

    private Limits limitsFor(Subject subject) {
        return switch (subject.type()) {
            case ACCOUNT -> properties.registered();
            case GUEST -> properties.guest();
            case GUEST_IP -> properties.guestIp();
            case GLOBAL, AUTOCOMPLETE -> throw new IllegalArgumentException("Expected a user or IP quota");
        };
    }

    private List<Subject> subjects(Subject subject, String guestIpId) {
        return guestIpId == null ? List.of(subject) : List.of(subject, new Subject(SubjectType.GUEST_IP, guestIpId));
    }

    private OffsetDateTime nextReset(OffsetDateTime now) {
        return now.toLocalDate().plusDays(1).atStartOfDay().atOffset(ZoneOffset.UTC);
    }
}
