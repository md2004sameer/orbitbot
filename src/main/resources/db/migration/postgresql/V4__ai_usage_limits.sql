CREATE TABLE ${appSchema}.ai_daily_usage (
    subject_type VARCHAR(16) NOT NULL,
    subject_id VARCHAR(64) NOT NULL,
    usage_date DATE NOT NULL,
    request_count INTEGER NOT NULL,
    tokens_used BIGINT NOT NULL,
    tokens_reserved BIGINT NOT NULL,
    cost_used DECIMAL(24,12) NOT NULL,
    cost_reserved DECIMAL(24,12) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (subject_type, subject_id, usage_date)
);

CREATE TABLE ${appSchema}.ai_usage_logs (
    request_id UUID PRIMARY KEY,
    subject_type VARCHAR(16) NOT NULL,
    subject_id VARCHAR(64) NOT NULL,
    guest_ip_id VARCHAR(64),
    document_id VARCHAR(36) NOT NULL,
    model VARCHAR(100) NOT NULL,
    usage_date DATE NOT NULL,
    input_tokens INTEGER,
    output_tokens INTEGER,
    reserved_tokens INTEGER NOT NULL,
    reserved_cost DECIMAL(24,12) NOT NULL,
    estimated_cost DECIMAL(24,12),
    status VARCHAR(16) NOT NULL CHECK (status IN ('RESERVED', 'SUCCESS', 'FAILED', 'UNKNOWN')),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    active_until TIMESTAMP WITH TIME ZONE
);

CREATE INDEX ai_usage_subject_created_idx ON ${appSchema}.ai_usage_logs(subject_type, subject_id, created_at);
CREATE INDEX ai_usage_guest_ip_created_idx ON ${appSchema}.ai_usage_logs(guest_ip_id, created_at);
CREATE INDEX ai_usage_active_idx ON ${appSchema}.ai_usage_logs(active_until);

CREATE TABLE ${appSchema}.ai_quota_lock (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    ip_hash_key UUID NOT NULL
);

INSERT INTO ${appSchema}.ai_quota_lock (id, ip_hash_key) VALUES (1, gen_random_uuid());
