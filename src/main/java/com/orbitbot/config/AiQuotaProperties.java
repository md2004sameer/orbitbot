package com.orbitbot.config;

import java.math.BigDecimal;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.PositiveOrZero;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.validation.annotation.Validated;

@Validated
@ConfigurationProperties("orbitbot.ai-quota")
public record AiQuotaProperties(
        @NotNull @Valid Limits guest,
        @NotNull @Valid Limits registered,
        @NotNull @Valid Limits guestIp,
        @Min(1) @Max(300_000) int maxInputTokens,
        @Min(1) @Max(32_768) int maxOutputTokens,
        @NotNull @PositiveOrZero @Digits(integer = 10, fraction = 6) BigDecimal dailyBudgetUsd,
        @NotNull @Positive @Digits(integer = 10, fraction = 6) BigDecimal inputUsdPerMillion,
        @NotNull @Positive @Digits(integer = 10, fraction = 6) BigDecimal outputUsdPerMillion) {

    public record Limits(
            @Positive int dailyRequests,
            @Positive long dailyTokens,
            @Positive int requestsPerMinute,
            @Positive int concurrentRequests) {
    }

    public int outputLimit(boolean autocomplete) {
        return autocomplete ? Math.min(96, maxOutputTokens) : maxOutputTokens;
    }

    public BigDecimal estimatedCost(long inputTokens, long outputTokens) {
        return inputUsdPerMillion.multiply(BigDecimal.valueOf(inputTokens))
                .add(outputUsdPerMillion.multiply(BigDecimal.valueOf(outputTokens)))
                .movePointLeft(6);
    }
}

@Configuration(proxyBeanMethods = false)
@EnableScheduling
@EnableConfigurationProperties(AiQuotaProperties.class)
class AiQuotaConfiguration {
}
