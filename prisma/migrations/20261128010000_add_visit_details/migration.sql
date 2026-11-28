ALTER TABLE "site_visitors" ADD COLUMN "first_seen_at" TIMESTAMP(3);

CREATE TABLE "site_visit_sessions" (
    "id" UUID NOT NULL,
    "visitor_id" VARCHAR(64) NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "entry_path" VARCHAR(1024) NOT NULL,
    "referrer_host" VARCHAR(253),
    "utm_source" VARCHAR(100),
    "utm_medium" VARCHAR(100),
    "utm_campaign" VARCHAR(100),
    "device" VARCHAR(32) NOT NULL,
    "browser" VARCHAR(60),
    "os" VARCHAR(60),
    "country" CHAR(2),
    "region" VARCHAR(100),
    CONSTRAINT "site_visit_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "site_visit_sessions_visitor_id_fkey"
        FOREIGN KEY ("visitor_id") REFERENCES "site_visitors"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "site_page_views" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "post_id" BIGINT,
    "path" VARCHAR(1024) NOT NULL,
    "viewed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "visible_seconds" INTEGER NOT NULL DEFAULT 0,
    "max_scroll_percent" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "site_page_views_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "site_page_views_session_id_fkey"
        FOREIGN KEY ("session_id") REFERENCES "site_visit_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "site_page_views_post_id_fkey"
        FOREIGN KEY ("post_id") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "site_visit_sessions_visitor_id_last_seen_at_idx" ON "site_visit_sessions"("visitor_id", "last_seen_at");
CREATE INDEX "site_visit_sessions_started_at_idx" ON "site_visit_sessions"("started_at");
CREATE INDEX "site_page_views_session_id_viewed_at_idx" ON "site_page_views"("session_id", "viewed_at");
CREATE INDEX "site_page_views_viewed_at_idx" ON "site_page_views"("viewed_at");
CREATE INDEX "site_page_views_post_id_idx" ON "site_page_views"("post_id");
