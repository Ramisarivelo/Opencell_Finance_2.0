CREATE TABLE "billing_revenue_line" (
	"run_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"scenario" text NOT NULL,
	"end_customer" text,
	"billable_customer" text,
	"short_code" text,
	"long_code" text,
	"project" text,
	"trans_type" text,
	"invoice_id" date,
	"vat_rate" numeric(9, 6),
	"invoice_line_id" text,
	"source" text,
	"revenue_category" text,
	"revenue_sub_category" text,
	"invoice_date" date,
	"accrual_date" date,
	"period_start_date" date,
	"period_end_date" date,
	"payment_terms" text,
	"due_date" date,
	"payment_status" text,
	"date_paid" date,
	"date_payment_expected" date,
	"bad_debt_status" text,
	"bad_debt_transfer_date" date,
	"currency" text,
	"base_amount_ex_vat" numeric(18, 2),
	"amount_inc_vat" numeric(18, 2),
	"amount_vat" numeric(18, 2),
	"deal_status" text,
	"sales_status" text,
	"note" text,
	"edited" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_revenue_line_run_line_uq" UNIQUE("run_id","line_no")
);
--> statement-breakpoint
CREATE TABLE "billing_revenue_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"closing_month" text NOT NULL,
	"source_kind" text NOT NULL,
	"source_ref" text NOT NULL,
	"source_sha256" text,
	"options" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"row_count" integer DEFAULT 0 NOT NULL,
	"edited_row_count" integer DEFAULT 0 NOT NULL,
	"committed_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"notes" text
);
--> statement-breakpoint
ALTER TABLE "billing_revenue_line" ADD CONSTRAINT "billing_revenue_line_run_id_billing_revenue_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."billing_revenue_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_revenue_line_scenario_idx" ON "billing_revenue_line" USING btree ("run_id","scenario");--> statement-breakpoint
CREATE INDEX "billing_revenue_run_month_idx" ON "billing_revenue_run" USING btree ("closing_month","status");--> statement-breakpoint
CREATE VIEW "public"."billing_revenue_active" AS (select r.id as run_id, r.created_at as run_created_at, r.created_by as run_created_by,
    r.closing_month, r.source_kind, r.source_ref,
    l.line_no, l.scenario, l.end_customer, l.billable_customer, l.short_code, l.long_code, l.project,
    l.trans_type, l.invoice_id, l.vat_rate, l.invoice_line_id, l.source, l.revenue_category,
    l.revenue_sub_category, l.invoice_date, l.accrual_date, l.period_start_date, l.period_end_date,
    l.payment_terms, l.due_date, l.payment_status, l.date_paid, l.date_payment_expected,
    l.bad_debt_status, l.bad_debt_transfer_date, l.currency, l.base_amount_ex_vat, l.amount_inc_vat,
    l.amount_vat, l.deal_status, l.sales_status, l.note, l.edited
  from billing_revenue_line l
  join billing_revenue_run r on r.id = l.run_id
  where r.status = 'active'
    and r.id = (
      select r2.id from billing_revenue_run r2
      where r2.status = 'active' and r2.closing_month = r.closing_month
        and exists (select 1 from billing_revenue_line l2 where l2.run_id = r2.id and l2.scenario = l.scenario)
      order by r2.committed_at desc nulls last, r2.created_at desc limit 1
    ));