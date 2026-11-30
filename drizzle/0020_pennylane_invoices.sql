CREATE TABLE "pennylane_customer" (
	"company_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"name" text,
	"vat_number" text,
	"raw" jsonb NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pennylane_customer_company_id_customer_id_pk" PRIMARY KEY("company_id","customer_id")
);
--> statement-breakpoint
CREATE TABLE "pennylane_invoice" (
	"company_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"invoice_number" text,
	"label" text,
	"status" text,
	"draft" boolean DEFAULT false NOT NULL,
	"credit_note" boolean DEFAULT false NOT NULL,
	"paid" boolean DEFAULT false NOT NULL,
	"customer_id" text,
	"currency" text,
	"exchange_rate" numeric(18, 6),
	"invoice_date" date,
	"due_date" date,
	"amount_incl_vat" numeric(18, 2),
	"amount_ex_vat" numeric(18, 2),
	"amount_vat" numeric(18, 2),
	"remaining_incl_vat" numeric(18, 2),
	"amount_incl_vat_eur" numeric(18, 2),
	"amount_vat_eur" numeric(18, 2),
	"credited_invoice_id" text,
	"external_reference" text,
	"pennylane_created_at" text,
	"pennylane_updated_at" text,
	"archived_at" text,
	"raw" jsonb NOT NULL,
	"lines_stale" boolean DEFAULT true NOT NULL,
	"lines_synced_at" timestamp with time zone,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pennylane_invoice_company_id_invoice_id_pk" PRIMARY KEY("company_id","invoice_id")
);
--> statement-breakpoint
CREATE TABLE "pennylane_invoice_line" (
	"company_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"line_id" text NOT NULL,
	"position" integer NOT NULL,
	"label" text,
	"description" text,
	"product_id" text,
	"quantity" numeric(18, 6),
	"unit" text,
	"unit_price" numeric(18, 6),
	"vat_rate" text,
	"currency" text,
	"amount_incl_vat" numeric(18, 2),
	"amount_ex_vat" numeric(18, 2),
	"amount_vat" numeric(18, 2),
	"period_start" date,
	"period_end" date,
	"raw" jsonb NOT NULL,
	CONSTRAINT "pennylane_invoice_line_company_id_line_id_pk" PRIMARY KEY("company_id","line_id")
);
--> statement-breakpoint
CREATE TABLE "pennylane_invoice_sync" (
	"company_id" text PRIMARY KEY NOT NULL,
	"watermark" text,
	"status" text DEFAULT 'idle' NOT NULL,
	"run" jsonb,
	"step" integer DEFAULT 0 NOT NULL,
	"error" text,
	"last_sync_at" timestamp with time zone,
	"last_full_sync_at" timestamp with time zone,
	"last_stats" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pennylane_invoice_line" ADD CONSTRAINT "pennylane_invoice_line_invoice_fk" FOREIGN KEY ("company_id","invoice_id") REFERENCES "public"."pennylane_invoice"("company_id","invoice_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pennylane_invoice_number_idx" ON "pennylane_invoice" USING btree ("invoice_number");--> statement-breakpoint
CREATE INDEX "pennylane_invoice_date_idx" ON "pennylane_invoice" USING btree ("company_id","invoice_date");--> statement-breakpoint
CREATE INDEX "pennylane_invoice_stale_idx" ON "pennylane_invoice" USING btree ("company_id","lines_stale");--> statement-breakpoint
CREATE INDEX "pennylane_invoice_line_invoice_idx" ON "pennylane_invoice_line" USING btree ("company_id","invoice_id");