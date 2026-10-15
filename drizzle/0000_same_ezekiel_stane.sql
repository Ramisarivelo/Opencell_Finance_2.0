CREATE TABLE "billing_completion" (
	"key" text PRIMARY KEY NOT NULL,
	"project_code" text,
	"customer" text NOT NULL,
	"values" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cutoff_draft" (
	"action" text NOT NULL,
	"month" text NOT NULL,
	"payload" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	CONSTRAINT "cutoff_draft_action_month_pk" PRIMARY KEY("action","month")
);
--> statement-breakpoint
CREATE TABLE "cutoff_extraction_job" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action" text NOT NULL,
	"month" text NOT NULL,
	"status" text NOT NULL,
	"phase" text NOT NULL,
	"state" jsonb NOT NULL,
	"progress" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pennylane_publication" (
	"scope" text PRIMARY KEY NOT NULL,
	"module" text NOT NULL,
	"fingerprint" text NOT NULL,
	"status" text NOT NULL,
	"remote_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"prepared" jsonb,
	"progress" jsonb
);
--> statement-breakpoint
CREATE TABLE "pennylane_read_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"payload" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mrr" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"closing_month" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	CONSTRAINT "mrr_closingMonth_unique" UNIQUE("closing_month")
);
--> statement-breakpoint
CREATE TABLE "mrr_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mrr_id" uuid NOT NULL,
	"version_id" uuid,
	"version_number" integer,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"kind" text NOT NULL,
	"summary" text NOT NULL,
	"detail" jsonb
);
--> statement-breakpoint
CREATE TABLE "mrr_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"scenario_id" uuid NOT NULL,
	"client" text NOT NULL,
	"project_code" text NOT NULL,
	"product" text NOT NULL,
	"frequency" text NOT NULL,
	"vat_percent" numeric(5, 2),
	"origin" text NOT NULL,
	"position" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mrr_ps_row" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"scenario_id" uuid NOT NULL,
	"client" text NOT NULL,
	"project_code" text,
	"product" text,
	"month" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"vat_percent" numeric(5, 2),
	"source" text NOT NULL,
	"source_sheet" text,
	"source_cell" text
);
--> statement-breakpoint
CREATE TABLE "mrr_scenario" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"code" text NOT NULL,
	"label" text NOT NULL,
	"position" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mrr_value" (
	"line_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"month" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mrr_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mrr_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"status" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"parent_version_id" uuid,
	"origin" text NOT NULL,
	"note" text,
	"horizon_start" text NOT NULL,
	"horizon_end" text NOT NULL,
	"actuals_source" text NOT NULL,
	"actuals_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"validated_at" timestamp with time zone,
	"validated_by" text
);
--> statement-breakpoint
CREATE TABLE "overdue_correction" (
	"company_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"expected_date" date NOT NULL,
	"revision" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" jsonb NOT NULL,
	CONSTRAINT "overdue_correction_company_id_invoice_id_pk" PRIMARY KEY("company_id","invoice_id")
);
--> statement-breakpoint
CREATE TABLE "overdue_date_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "overdue_date_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"invoice_number" text NOT NULL,
	"previous_date" date NOT NULL,
	"new_date" date NOT NULL,
	"origin" text NOT NULL,
	"rule_days" integer,
	"actor" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revision" integer NOT NULL,
	"source" jsonb NOT NULL,
	CONSTRAINT "overdue_date_change_revision_uq" UNIQUE("company_id","invoice_id","revision")
);
--> statement-breakpoint
CREATE TABLE "overdue_extraction" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" text NOT NULL,
	"as_of_date" date NOT NULL,
	"status" text NOT NULL,
	"step" integer DEFAULT 0 NOT NULL,
	"state" jsonb NOT NULL,
	"error" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "overdue_publication" (
	"scope" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"dataset_id" text NOT NULL,
	"company_id" text NOT NULL,
	"status" text NOT NULL,
	"source_url" text NOT NULL,
	"drive_id" text,
	"item_id" text,
	"previous_etag" text,
	"previous_modified_at" text,
	"new_etag" text,
	"rows" jsonb NOT NULL,
	"counts" jsonb NOT NULL,
	"request_id" text,
	"actor" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "overdue_publication_lock" (
	"scope" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"actor" text NOT NULL,
	"acquired_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_setting" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"module" text NOT NULL,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text,
	"before" jsonb,
	"after" jsonb
);
--> statement-breakpoint
CREATE TABLE "fact_revenue_line" (
	"snapshot_id" uuid NOT NULL,
	"invoice_id" text NOT NULL,
	"invoice_line_id" text NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"end_customer" text,
	"billable_customer" text,
	"short_code" text,
	"long_code" text,
	"project" text,
	"revenue_category" text,
	"revenue_sub_category" text,
	"vat_rate" numeric(9, 6),
	"invoice_date" date,
	"accrual_date" date,
	"period_start_date" date,
	"period_end_date" date,
	"due_date" date,
	"date_paid" date,
	"payment_terms" text,
	"payment_status" text,
	"base_amount_ex_vat" numeric(18, 2),
	"amount_vat" numeric(18, 2),
	"amount_inc_vat" numeric(18, 2),
	"currency" text,
	"deal_status" text,
	"sales_status" text,
	"scenario" text,
	"source" text,
	"period" text,
	CONSTRAINT "fact_revenue_line_snapshot_id_invoice_id_invoice_line_id_seq_pk" PRIMARY KEY("snapshot_id","invoice_id","invoice_line_id","seq")
);
--> statement-breakpoint
CREATE TABLE "fact_revenue_snapshot" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fetched_by" text NOT NULL,
	"dataset_id" text NOT NULL,
	"row_count" integer NOT NULL,
	"latest_invoice_date" date
);
--> statement-breakpoint
ALTER TABLE "mrr_change" ADD CONSTRAINT "mrr_change_mrr_id_mrr_id_fk" FOREIGN KEY ("mrr_id") REFERENCES "public"."mrr"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrr_change" ADD CONSTRAINT "mrr_change_version_id_mrr_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."mrr_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrr_line" ADD CONSTRAINT "mrr_line_version_id_mrr_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."mrr_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrr_line" ADD CONSTRAINT "mrr_line_scenario_id_mrr_scenario_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."mrr_scenario"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrr_ps_row" ADD CONSTRAINT "mrr_ps_row_version_id_mrr_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."mrr_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrr_ps_row" ADD CONSTRAINT "mrr_ps_row_scenario_id_mrr_scenario_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."mrr_scenario"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrr_scenario" ADD CONSTRAINT "mrr_scenario_version_id_mrr_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."mrr_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrr_value" ADD CONSTRAINT "mrr_value_line_id_mrr_line_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."mrr_line"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrr_value" ADD CONSTRAINT "mrr_value_version_id_mrr_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."mrr_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrr_version" ADD CONSTRAINT "mrr_version_mrr_id_mrr_id_fk" FOREIGN KEY ("mrr_id") REFERENCES "public"."mrr"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_revenue_line" ADD CONSTRAINT "fact_revenue_line_snapshot_id_fact_revenue_snapshot_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."fact_revenue_snapshot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mrr_change_mrr_idx" ON "mrr_change" USING btree ("mrr_id","at");--> statement-breakpoint
CREATE INDEX "mrr_line_version_idx" ON "mrr_line" USING btree ("version_id","scenario_id");--> statement-breakpoint
CREATE INDEX "mrr_ps_row_version_idx" ON "mrr_ps_row" USING btree ("version_id","scenario_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mrr_scenario_code_idx" ON "mrr_scenario" USING btree ("version_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "mrr_value_line_month_idx" ON "mrr_value" USING btree ("line_id","month");--> statement-breakpoint
CREATE INDEX "mrr_value_version_idx" ON "mrr_value" USING btree ("version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mrr_version_number_idx" ON "mrr_version" USING btree ("mrr_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "mrr_version_single_draft_idx" ON "mrr_version" USING btree ("mrr_id") WHERE status = 'DRAFT';--> statement-breakpoint
CREATE INDEX "overdue_date_change_company_idx" ON "overdue_date_change" USING btree ("company_id","id");--> statement-breakpoint
CREATE INDEX "overdue_extraction_company_idx" ON "overdue_extraction" USING btree ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "audit_log_entity_idx" ON "audit_log" USING btree ("module","entity","entity_id");--> statement-breakpoint
CREATE INDEX "audit_log_at_index" ON "audit_log" USING btree ("at");--> statement-breakpoint
CREATE INDEX "fact_revenue_line_long_code_idx" ON "fact_revenue_line" USING btree ("long_code");--> statement-breakpoint
CREATE INDEX "fact_revenue_line_customer_idx" ON "fact_revenue_line" USING btree ("end_customer");--> statement-breakpoint
CREATE INDEX "fact_revenue_line_invoice_date_idx" ON "fact_revenue_line" USING btree ("invoice_date");