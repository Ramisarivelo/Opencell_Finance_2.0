CREATE TABLE "fact_forecast_line" (
	"snapshot_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"source" text,
	"trans_type" text,
	"scenario" text,
	"period" text,
	"period_month" text,
	"end_customer" text,
	"billable_customer" text,
	"short_code" text,
	"long_code" text,
	"project" text,
	"revenue_category" text,
	"revenue_sub_category" text,
	"deal_status" text,
	"sales_status" text,
	"mrr" numeric(18, 2),
	"base_amount_ex_vat" numeric(18, 2),
	"invoice_date" date,
	"period_start_date" date,
	"period_end_date" date,
	CONSTRAINT "fact_forecast_line_snapshot_id_seq_pk" PRIMARY KEY("snapshot_id","seq")
);
--> statement-breakpoint
CREATE TABLE "fact_forecast_snapshot" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fetched_by" text NOT NULL,
	"dataset_id" text NOT NULL,
	"row_count" integer NOT NULL,
	"has_mrr_column" boolean DEFAULT false NOT NULL,
	"discovery" jsonb,
	"warnings" jsonb
);
--> statement-breakpoint
ALTER TABLE "fact_forecast_line" ADD CONSTRAINT "fact_forecast_line_snapshot_id_fact_forecast_snapshot_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."fact_forecast_snapshot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fact_forecast_line_scenario_idx" ON "fact_forecast_line" USING btree ("snapshot_id","scenario");