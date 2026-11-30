CREATE TABLE "pennylane_invoice_category" (
	"company_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"category_id" text NOT NULL,
	"label" text,
	"weight" numeric(18, 6),
	"category_group_id" text,
	"analytical_code" text,
	"raw" jsonb NOT NULL,
	CONSTRAINT "pennylane_invoice_category_company_id_invoice_id_category_id_pk" PRIMARY KEY("company_id","invoice_id","category_id")
);
--> statement-breakpoint
ALTER TABLE "pennylane_customer" ADD COLUMN "payment_conditions" text;--> statement-breakpoint
ALTER TABLE "pennylane_customer" ADD COLUMN "billing_city" text;--> statement-breakpoint
ALTER TABLE "pennylane_customer" ADD COLUMN "billing_country" text;--> statement-breakpoint
ALTER TABLE "pennylane_invoice" ADD COLUMN "pdf_invoice_subject" text;--> statement-breakpoint
ALTER TABLE "pennylane_invoice" ADD COLUMN "paid_date" date;--> statement-breakpoint
ALTER TABLE "pennylane_invoice_category" ADD CONSTRAINT "pennylane_invoice_category_invoice_fk" FOREIGN KEY ("company_id","invoice_id") REFERENCES "public"."pennylane_invoice"("company_id","invoice_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pennylane_invoice_category_group_idx" ON "pennylane_invoice_category" USING btree ("company_id","category_group_id");