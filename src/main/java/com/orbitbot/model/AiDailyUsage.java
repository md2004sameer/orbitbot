package com.orbitbot.model;

import java.math.BigDecimal;

public record AiDailyUsage(
        int requestCount, long tokensUsed, long tokensReserved, BigDecimal costUsed, BigDecimal costReserved) {

    public static final AiDailyUsage EMPTY = new AiDailyUsage(0, 0, 0, BigDecimal.ZERO, BigDecimal.ZERO);
    public static final Subject GLOBAL = new Subject(SubjectType.GLOBAL, "orbitbot");

    public enum SubjectType { ACCOUNT, GUEST, GUEST_IP, GLOBAL, AUTOCOMPLETE }

    public record Subject(SubjectType type, String id) {}
}
