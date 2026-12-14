package com.orbitbot.dto;

import java.time.Instant;

public record AiUsageResponse(
        String plan, int dailyRequestLimit, int remainingRequests, long dailyTokenLimit,
        long remainingTokens, Instant resetsAt, int remainingCompletions) {}
