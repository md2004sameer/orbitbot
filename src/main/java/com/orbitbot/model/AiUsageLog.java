package com.orbitbot.model;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.UUID;

import com.orbitbot.model.AiDailyUsage.Subject;

public record AiUsageLog(
        UUID requestId,
        Subject subject,
        String guestIpId,
        String documentId,
        String model,
        LocalDate usageDate,
        int reservedTokens,
        BigDecimal reservedCost,
        OffsetDateTime createdAt,
        OffsetDateTime activeUntil) {

    public enum Status { RESERVED, SUCCESS, FAILED, UNKNOWN }
}
