CREATE TABLE "customer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"billable_customer_id" uuid,
	"country" text,
	"short_code" text,
	"group_name" text,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"vat_rate" numeric(9, 6),
	"vat_regime" text,
	"payment_delay_days" integer,
	"pennylane_customer_id" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_alias" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"alias" text NOT NULL,
	"alias_key" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_billing_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"project_code" text DEFAULT '' NOT NULL,
	"project_name" text,
	"product" text DEFAULT '' NOT NULL,
	"line_key" text NOT NULL,
	"frequency" text,
	"vat_rate" numeric(9, 6),
	"first_billing_date" date,
	"payment_delay_days" integer,
	"revenue_category" text,
	"deal_status" text,
	"status" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_billable_customer_id_customer_id_fk" FOREIGN KEY ("billable_customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_alias" ADD CONSTRAINT "customer_alias_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_billing_line" ADD CONSTRAINT "customer_billing_line_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_name_key_idx" ON "customer" USING btree ("name_key");--> statement-breakpoint
CREATE INDEX "customer_status_idx" ON "customer" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_alias_key_idx" ON "customer_alias" USING btree ("alias_key");--> statement-breakpoint
CREATE INDEX "customer_alias_customer_idx" ON "customer_alias" USING btree ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_billing_line_key_idx" ON "customer_billing_line" USING btree ("customer_id","kind","line_key");--> statement-breakpoint
CREATE INDEX "customer_billing_line_project_idx" ON "customer_billing_line" USING btree ("project_code");