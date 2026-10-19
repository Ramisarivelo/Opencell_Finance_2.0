CREATE TABLE "mrr_negative_ack" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"scenario_code" text NOT NULL,
	"client" text NOT NULL,
	"project_code" text NOT NULL,
	"product" text NOT NULL,
	"month" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"note" text,
	"confirmed_by" text NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mrr_negative_ack" ADD CONSTRAINT "mrr_negative_ack_version_id_mrr_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."mrr_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mrr_negative_ack_cell_idx" ON "mrr_negative_ack" USING btree ("version_id","scenario_code","client","project_code","product","month");