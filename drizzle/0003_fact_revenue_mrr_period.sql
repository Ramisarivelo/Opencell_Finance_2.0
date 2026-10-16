ALTER TABLE "fact_revenue_line" ADD COLUMN "trans_type" text;--> statement-breakpoint
ALTER TABLE "fact_revenue_line" ADD COLUMN "period_month" text;--> statement-breakpoint
ALTER TABLE "fact_revenue_line" ADD COLUMN "mrr" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "fact_revenue_snapshot" ADD COLUMN "has_mrr_column" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "fact_revenue_snapshot" ADD COLUMN "warnings" jsonb;--> statement-breakpoint
ALTER TABLE "fact_revenue_snapshot" ADD COLUMN "stats" jsonb;--> statement-breakpoint
CREATE INDEX "fact_revenue_line_period_idx" ON "fact_revenue_line" USING btree ("snapshot_id","period_month");