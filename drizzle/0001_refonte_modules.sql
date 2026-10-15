CREATE TABLE "fae_accrual" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"validation_id" uuid NOT NULL,
	"closing_month" text NOT NULL,
	"accrual_date" date NOT NULL,
	"end_customer" text,
	"billable_customer" text,
	"invoice_label" text,
	"long_code" text,
	"short_code" text,
	"project" text,
	"revenue_category" text,
	"revenue_sub_category" text,
	"base_amount_ex_vat" numeric(18, 2) NOT NULL,
	"vat_rate" numeric(9, 6),
	"amount_vat" numeric(18, 2) NOT NULL,
	"amount_inc_vat" numeric(18, 2) NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"period_start_date" date,
	"period_end_date" date,
	"account" text,
	"source" text,
	"line_no" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"validated_by" text NOT NULL,
	"validated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_at" timestamp with time zone,
	"superseded_by_validation_id" uuid,
	"source_draft_revision" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "overdue_invoice" (
	"company_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"invoice_number" text NOT NULL,
	"customer_id" text NOT NULL,
	"customer" text NOT NULL,
	"currency" text NOT NULL,
	"invoice_date" date NOT NULL,
	"due_date" date NOT NULL,
	"total" numeric(18, 2) NOT NULL,
	"remaining" numeric(18, 2) NOT NULL,
	"lines" jsonb NOT NULL,
	"pennylane_updated_at" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "overdue_invoice_company_id_invoice_id_pk" PRIMARY KEY("company_id","invoice_id")
);
--> statement-breakpoint
CREATE TABLE "overdue_payment_date" (
	"company_id" text NOT NULL,
	"pennylane_invoice_id" text NOT NULL,
	"invoice_line_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"customer" text NOT NULL,
	"due_date" date NOT NULL,
	"currency" text NOT NULL,
	"amount_incl_vat" numeric(18, 2) NOT NULL,
	"base_amount_ex_vat" numeric(18, 2) NOT NULL,
	"invoice_remaining" numeric(18, 2) NOT NULL,
	"expected_payment_date" date NOT NULL,
	"revision" integer NOT NULL,
	"validated_by" text NOT NULL,
	"validated_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'validated' NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "overdue_payment_date_company_id_pennylane_invoice_id_invoice_line_id_pk" PRIMARY KEY("company_id","pennylane_invoice_id","invoice_line_id")
);
--> statement-breakpoint
CREATE TABLE "overdue_sync_state" (
	"company_id" text PRIMARY KEY NOT NULL,
	"watermark" text,
	"last_as_of_date" date,
	"last_sync_at" timestamp with time zone,
	"initial_sync_at" timestamp with time zone,
	"last_full_sync_at" timestamp with time zone,
	"last_stats" jsonb,
	"status" text DEFAULT 'idle' NOT NULL,
	"run" jsonb,
	"step" integer DEFAULT 0 NOT NULL,
	"error" text,
	"started_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mrr" DROP CONSTRAINT "mrr_closingMonth_unique";--> statement-breakpoint
DROP INDEX "mrr_version_single_draft_idx";--> statement-breakpoint
ALTER TABLE "mrr_line" ADD COLUMN "project_name" text;--> statement-breakpoint
ALTER TABLE "mrr_line" ADD COLUMN "start_date" text;--> statement-breakpoint
ALTER TABLE "mrr_ps_row" ADD COLUMN "project_name" text;--> statement-breakpoint
ALTER TABLE "mrr_version" ADD COLUMN "label" text;--> statement-breakpoint
ALTER TABLE "mrr_version" ADD COLUMN "closing_month" text;--> statement-breakpoint
CREATE INDEX "fae_accrual_month_status_idx" ON "fae_accrual" USING btree ("closing_month","status");--> statement-breakpoint
CREATE INDEX "fae_accrual_validation_idx" ON "fae_accrual" USING btree ("validation_id");--> statement-breakpoint
CREATE INDEX "overdue_invoice_due_idx" ON "overdue_invoice" USING btree ("company_id","due_date");--> statement-breakpoint
CREATE INDEX "overdue_payment_date_invoice_idx" ON "overdue_payment_date" USING btree ("company_id","invoice_id");