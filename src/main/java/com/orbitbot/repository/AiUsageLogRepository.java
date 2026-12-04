package com.orbitbot.repository;

import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.UUID;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import com.orbitbot.dto.AiTokenUsage;
import com.orbitbot.model.AiDailyUsage.Subject;
import com.orbitbot.model.AiDailyUsage.SubjectType;
import com.orbitbot.model.AiUsageLog;
import com.orbitbot.model.AiUsageLog.Status;

@Repository
public class AiUsageLogRepository {
    private final JdbcTemplate jdbc;
    private final String table;

    public AiUsageLogRepository(JdbcTemplate jdbc, @Value("${spring.flyway.default-schema}") String schema) {
        this.jdbc = jdbc;
        this.table = schema + ".ai_usage_logs";
    }

    public boolean exists(UUID requestId) {
        return !jdbc.queryForList("SELECT request_id FROM " + table + " WHERE request_id = ?", UUID.class, requestId)
                .isEmpty();
    }

    public Window recentRequests(Subject subject, OffsetDateTime since) {
        return window(subject, "created_at", since);
    }

    public Window activeRequests(Subject subject, OffsetDateTime now) {
        return window(subject, "active_until", now);
    }

    private Window window(Subject subject, String timeColumn, OffsetDateTime after) {
        String sql = "SELECT COUNT(*), MIN(%s) FROM %s WHERE %s > ? AND "
                .formatted(timeColumn, table, timeColumn);
        return subject.type() == SubjectType.GUEST_IP
                ? jdbc.queryForObject(sql + "guest_ip_id = ?", Window::read, after, subject.id())
                : jdbc.queryForObject(sql + "subject_type = ? AND subject_id = ?", Window::read,
                        after, subject.type().name(), subject.id());
    }

    public void insert(AiUsageLog log) {
        jdbc.update("""
                INSERT INTO %s (request_id, subject_type, subject_id, guest_ip_id, document_id, model, usage_date,
                    reserved_tokens, reserved_cost, status, created_at, active_until)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RESERVED', ?, ?)
                """.formatted(table), log.requestId(), log.subject().type().name(), log.subject().id(), log.guestIpId(),
                log.documentId(), log.model(), log.usageDate(), log.reservedTokens(), log.reservedCost(),
                log.createdAt(), log.activeUntil());
    }

    public boolean finish(UUID requestId, Status status, AiTokenUsage usage, BigDecimal estimatedCost,
            boolean releaseActiveSlot) {
        int updated = jdbc.update("""
                UPDATE %s SET status = ?, input_tokens = ?, output_tokens = ?, estimated_cost = ?,
                    active_until = CASE WHEN ? THEN NULL ELSE active_until END
                WHERE request_id = ? AND status IN ('RESERVED', 'UNKNOWN')
                """.formatted(table), status.name(), usage == null ? null : usage.inputTokens(),
                usage == null ? null : usage.outputTokens(), estimatedCost, releaseActiveSlot, requestId);
        return updated == 1;
    }

    public void expireActiveSlots(OffsetDateTime now) {
        jdbc.update("""
                UPDATE %s SET status = 'UNKNOWN', active_until = NULL
                WHERE active_until <= ? AND status IN ('RESERVED', 'UNKNOWN')
                """.formatted(table), now);
    }

    public record Window(long count, OffsetDateTime first) {
        private static Window read(java.sql.ResultSet rows, int row) throws java.sql.SQLException {
            return new Window(rows.getLong(1), rows.getObject(2, OffsetDateTime.class));
        }
    }
}
