CREATE TABLE "site_visitors" (
    "id" VARCHAR(64) NOT NULL,
    "username" VARCHAR(50),
    "page_views" BIGINT NOT NULL DEFAULT 0,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_visitors_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "site_visitors_last_seen_at_idx" ON "site_visitors"("last_seen_at");
