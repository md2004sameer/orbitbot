package com.orbitbot.exception;

import java.time.OffsetDateTime;

public class AiQuotaExceededException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    private final Reason reason;
    private final OffsetDateTime retryAt;

    public AiQuotaExceededException(Reason reason, String message, OffsetDateTime retryAt) {
        super(message);
        this.reason = reason;
        this.retryAt = retryAt;
    }

    public Reason reason() { return reason; }
    public OffsetDateTime retryAt() { return retryAt; }

    public enum Reason {
        DAILY_REQUEST_LIMIT, DAILY_TOKEN_LIMIT, RATE_LIMIT, CONCURRENCY_LIMIT, GLOBAL_BUDGET,
        INPUT_TOO_LARGE, DUPLICATE_REQUEST
    }
}
