CREATE TABLE "billable_customer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"legal_name" text,
	"status" text DEFAULT 'active' NOT NULL,
	"pennylane_customer_id" text,
	"country" text,
	"city" text,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"vat_rate" numeric(9, 6),
	"vat_regime" text,
	"payment_delay_days" integer,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billable_customer_alias" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"billable_customer_id" uuid NOT NULL,
	"alias" text NOT NULL,
	"alias_key" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"end_customer_id" uuid NOT NULL,
	"billable_customer_id" uuid,
	"kind" text NOT NULL,
	"long_code" text NOT NULL,
	"project_code" text,
	"project_name" text,
	"product" text DEFAULT '' NOT NULL,
	"line_key" text NOT NULL,
	"frequency" text,
	"first_billing_date" date,
	"first_billing_source" text,
	"vat_rate" numeric(9, 6),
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
CREATE TABLE "end_customer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"short_code" text,
	"group_name" text,
	"country" text,
	"status" text DEFAULT 'active' NOT NULL,
	"billable_customer_id" uuid,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "end_customer_alias" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"end_customer_id" uuid NOT NULL,
	"alias" text NOT NULL,
	"alias_key" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "billable_customer_alias" ADD CONSTRAINT "billable_customer_alias_billable_customer_id_billable_customer_id_fk" FOREIGN KEY ("billable_customer_id") REFERENCES "public"."billable_customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_line" ADD CONSTRAINT "billing_line_end_customer_id_end_customer_id_fk" FOREIGN KEY ("end_customer_id") REFERENCES "public"."end_customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_line" ADD CONSTRAINT "billing_line_billable_customer_id_billable_customer_id_fk" FOREIGN KEY ("billable_customer_id") REFERENCES "public"."billable_customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "end_customer" ADD CONSTRAINT "end_customer_billable_customer_id_billable_customer_id_fk" FOREIGN KEY ("billable_customer_id") REFERENCES "public"."billable_customer"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "end_customer_alias" ADD CONSTRAINT "end_customer_alias_end_customer_id_end_customer_id_fk" FOREIGN KEY ("end_customer_id") REFERENCES "public"."end_customer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billable_customer_name_key_idx" ON "billable_customer" USING btree ("name_key");--> statement-breakpoint
CREATE INDEX "billable_customer_pennylane_idx" ON "billable_customer" USING btree ("pennylane_customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billable_customer_alias_key_idx" ON "billable_customer_alias" USING btree ("alias_key");--> statement-breakpoint
CREATE INDEX "billable_customer_alias_owner_idx" ON "billable_customer_alias" USING btree ("billable_customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_line_key_idx" ON "billing_line" USING btree ("kind","line_key");--> statement-breakpoint
CREATE INDEX "billing_line_end_customer_idx" ON "billing_line" USING btree ("end_customer_id");--> statement-breakpoint
CREATE INDEX "billing_line_billable_idx" ON "billing_line" USING btree ("billable_customer_id");--> statement-breakpoint
CREATE INDEX "billing_line_long_code_idx" ON "billing_line" USING btree ("long_code");--> statement-breakpoint
CREATE UNIQUE INDEX "end_customer_name_key_idx" ON "end_customer" USING btree ("name_key");--> statement-breakpoint
CREATE INDEX "end_customer_short_code_idx" ON "end_customer" USING btree ("short_code");--> statement-breakpoint
CREATE INDEX "end_customer_billable_idx" ON "end_customer" USING btree ("billable_customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "end_customer_alias_key_idx" ON "end_customer_alias" USING btree ("alias_key");--> statement-breakpoint
CREATE INDEX "end_customer_alias_owner_idx" ON "end_customer_alias" USING btree ("end_customer_id");