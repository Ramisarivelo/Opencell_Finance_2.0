ALTER TABLE "fact_forecast_line" ADD COLUMN "revenue_mtd" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "fact_forecast_snapshot" ADD COLUMN "has_revenue_mtd_column" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "fact_revenue_line" ADD COLUMN "revenue_mtd" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "fact_revenue_snapshot" ADD COLUMN "has_revenue_mtd_column" boolean DEFAULT false NOT NULL;