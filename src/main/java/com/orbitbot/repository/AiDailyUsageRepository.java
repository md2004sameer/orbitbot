package com.orbitbot.repository;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.UUID;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import com.orbitbot.model.AiDailyUsage;
import com.orbitbot.model.AiDailyUsage.Subject;

@Repository
public class AiDailyUsageRepository {
    private final JdbcTemplate jdbc;
    private final String table;
    private final String lockTable;

    public AiDailyUsageRepository(JdbcTemplate jdbc, @Value("${spring.flyway.default-schema}") String schema) {
        this.jdbc = jdbc;
        this.table = schema + ".ai_daily_usage";
        this.lockTable = schema + ".ai_quota_lock";
    }

    public void lockQuotas() {
        // This row also serializes requests that straddle midnight, when the daily rows differ.
        jdbc.queryForObject("SELECT id FROM " + lockTable + " WHERE id = 1 FOR UPDATE", Integer.class);
    }

    public UUID ipHashKey() {
        return jdbc.queryForObject("SELECT ip_hash_key FROM " + lockTable + " WHERE id = 1", UUID.class);
    }

    public AiDailyUsage find(Subject subject, LocalDate date) {
        return jdbc.query("""
                SELECT request_count, tokens_used, tokens_reserved, cost_used, cost_reserved
                FROM %s WHERE subject_type = ? AND subject_id = ? AND usage_date = ?
                """.formatted(table),
                (rs, row) -> new AiDailyUsage(rs.getInt(1), rs.getLong(2), rs.getLong(3),
                        rs.getBigDecimal(4), rs.getBigDecimal(5)),
                subject.type().name(), subject.id(), date).stream().findFirst().orElse(AiDailyUsage.EMPTY);
    }

    public void reserve(Subject subject, LocalDate date, OffsetDateTime now, int tokens, BigDecimal cost) {
        int updated = jdbc.update("""
                UPDATE %s SET request_count = request_count + 1, tokens_reserved = tokens_reserved + ?,
                    cost_reserved = cost_reserved + ?, updated_at = ?
                WHERE subject_type = ? AND subject_id = ? AND usage_date = ?
                """.formatted(table), tokens, cost, now, subject.type().name(), subject.id(), date);
        if (updated == 0) {
            jdbc.update("""
                    INSERT INTO %s (subject_type, subject_id, usage_date, request_count, tokens_used,
                        tokens_reserved, cost_used, cost_reserved, updated_at)
                    VALUES (?, ?, ?, 1, 0, ?, 0, ?, ?)
                    """.formatted(table), subject.type().name(), subject.id(), date, tokens, cost, now);
        }
    }

    public void settle(Subject subject, LocalDate date, OffsetDateTime now, int reservedTokens,
            long usedTokens, BigDecimal reservedCost, BigDecimal usedCost) {
        jdbc.update("""
                UPDATE %s SET tokens_reserved = tokens_reserved - ?, tokens_used = tokens_used + ?,
                    cost_reserved = cost_reserved - ?, cost_used = cost_used + ?, updated_at = ?
                WHERE subject_type = ? AND subject_id = ? AND usage_date = ?
                """.formatted(table), reservedTokens, usedTokens, reservedCost, usedCost, now,
                subject.type().name(), subject.id(), date);
    }
}
