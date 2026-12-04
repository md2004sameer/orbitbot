package com.orbitbot.service;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import org.springframework.stereotype.Service;

import com.orbitbot.config.AiQuotaProperties;
import com.orbitbot.dto.AiUsageResponse;
import com.orbitbot.model.AiDailyUsage.Subject;
import com.orbitbot.model.AiDailyUsage.SubjectType;
import com.orbitbot.model.AiUsageLog.Status;
import com.orbitbot.repository.AiDailyUsageRepository;
import com.orbitbot.service.DeepSeekAiService.AiResult;
import com.orbitbot.service.DeepSeekAiService.AiUnavailableException;
import com.orbitbot.service.DeepSeekAiService.ConversationMessage;

@Service
public class AiUsageService {
    private final DeepSeekAiService provider;
    private final AiQuotaService quotas;
    private final AiQuotaProperties properties;
    private final AiDailyUsageRepository dailyUsage;

    public AiUsageService(DeepSeekAiService provider, AiQuotaService quotas, AiQuotaProperties properties,
            AiDailyUsageRepository dailyUsage) {
        this.provider = provider;
        this.quotas = quotas;
        this.properties = properties;
        this.dailyUsage = dailyUsage;
    }

    public Answer respond(DocumentOwner owner, String address, UUID idempotencyKey, String documentId,
            String title, String documentText, String documentStructure, String selectedText, String scope, String instruction,
            List<ConversationMessage> conversation) {
        var prepared = provider.prepare(title, documentText, documentStructure, selectedText, scope, instruction, conversation,
                properties.maxOutputTokens());
        Subject subject = subjectFor(owner);
        String guestIpId = owner.guestId() == null ? null : hashAddress(address);
        UUID requestId = idempotencyKey == null ? UUID.randomUUID() : idempotencyKey;
        var reservation = quotas.reserve(subject, guestIpId, requestId, documentId, prepared.model(),
                prepared.estimatedInputTokens());

        // reserve() has committed. Provider latency holds no database locks or connection.
        AiResult result;
        try {
            result = provider.respond(prepared);
        } catch (AiUnavailableException failure) {
            Status status = failure.rejected() || failure.usage() != null ? Status.FAILED : Status.UNKNOWN;
            quotas.complete(reservation, status, failure.usage(), failure.providerFinished());
            throw failure;
        }
        quotas.complete(reservation, result.usage() == null ? Status.UNKNOWN : Status.SUCCESS, result.usage(), true);
        return new Answer(result, quotas.usage(subject, guestIpId));
    }

    public AiUsageResponse usage(DocumentOwner owner, String address) {
        return quotas.usage(subjectFor(owner), owner.guestId() == null ? null : hashAddress(address));
    }

    private Subject subjectFor(DocumentOwner owner) {
        return owner.userId() == null ? new Subject(SubjectType.GUEST, owner.guestId())
                : new Subject(SubjectType.ACCOUNT, owner.userId());
    }

    private String hashAddress(String address) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            byte[] key = dailyUsage.ipHashKey().toString().getBytes(StandardCharsets.UTF_8);
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(normalizeAddress(address)));
        } catch (GeneralSecurityException exception) {
            throw new IllegalStateException("Unable to hash the guest IP address", exception);
        }
    }

    private byte[] normalizeAddress(String address) {
        // Only parse address literals supplied by the servlet container. Never resolve hostnames.
        if (address != null && (address.matches("[0-9]+(\\.[0-9]+){3}")
                || (address.contains(":") && address.matches("[0-9a-fA-F:.]+")))) {
            try {
                return InetAddress.getByName(address).getAddress();
            } catch (UnknownHostException ignored) {
                // Use the same fallback bucket for any missing or invalid address.
            }
        }
        return new byte[0];
    }

    public record Answer(AiResult result, AiUsageResponse usage) {}
}
