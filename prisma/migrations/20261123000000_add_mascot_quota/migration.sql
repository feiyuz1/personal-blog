-- Mascot quota persistence and AI cost protection.
-- Daily rules use Asia/Shanghai calendar days; monetary values use integer micros.

CREATE TYPE "MascotUsageScope" AS ENUM ('VISITOR', 'IP');
CREATE TYPE "MascotBudgetPeriod" AS ENUM ('DAY', 'MONTH');
CREATE TYPE "MascotReservationKind" AS ENUM ('CHAT', 'TTS');
CREATE TYPE "MascotReservationStatus" AS ENUM ('RESERVED', 'SETTLED', 'RELEASED', 'UNKNOWN');

CREATE TABLE "mascot_usage" (
    "id" BIGSERIAL NOT NULL,
    "scope" "MascotUsageScope" NOT NULL,
    "identity" VARCHAR(128) NOT NULL,
    "day" VARCHAR(10) NOT NULL,
    "chat_count" INTEGER NOT NULL DEFAULT 0,
    "tts_chars" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" BIGINT NOT NULL DEFAULT 0,
    "output_tokens" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mascot_usage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mascot_usage_scope_identity_day_key"
    ON "mascot_usage"("scope", "identity", "day");
CREATE INDEX "mascot_usage_day_idx" ON "mascot_usage"("day");

CREATE TABLE "mascot_budgets" (
    "id" BIGSERIAL NOT NULL,
    "period_type" "MascotBudgetPeriod" NOT NULL,
    "period_key" VARCHAR(10) NOT NULL,
    "budget_micros" BIGINT NOT NULL DEFAULT 0,
    "actual_micros" BIGINT NOT NULL DEFAULT 0,
    "reserved_micros" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mascot_budgets_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mascot_budgets_period_type_period_key_key"
    ON "mascot_budgets"("period_type", "period_key");

CREATE TABLE "mascot_cost_reservations" (
    "id" BIGSERIAL NOT NULL,
    "request_id" VARCHAR(64) NOT NULL,
    "kind" "MascotReservationKind" NOT NULL,
    "day_key" VARCHAR(10) NOT NULL,
    "month_key" VARCHAR(7) NOT NULL,
    "visitor_identity" VARCHAR(128) NOT NULL,
    "ip_identity" VARCHAR(128) NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "reserved_micros" BIGINT NOT NULL,
    "actual_micros" BIGINT NOT NULL DEFAULT 0,
    "input_price_micros_per_million" BIGINT NOT NULL DEFAULT 0,
    "output_price_micros_per_million" BIGINT NOT NULL DEFAULT 0,
    "tts_price_micros_per_million_chars" BIGINT NOT NULL DEFAULT 0,
    "reserved_input_tokens" INTEGER NOT NULL DEFAULT 0,
    "reserved_output_tokens" INTEGER NOT NULL DEFAULT 0,
    "reserved_chars" INTEGER NOT NULL DEFAULT 0,
    "status" "MascotReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settled_at" TIMESTAMP(3),

    CONSTRAINT "mascot_cost_reservations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mascot_cost_reservations_request_id_key"
    ON "mascot_cost_reservations"("request_id");
CREATE INDEX "mascot_cost_reservations_status_created_at_idx"
    ON "mascot_cost_reservations"("status", "created_at");
