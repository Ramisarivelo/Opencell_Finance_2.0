CREATE TABLE "prediction_t15_batch" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"observation_run_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"payload_hash" text NOT NULL,
	"report_hash" text NOT NULL,
	"archive_id" uuid NOT NULL,
	"as_of_date" date NOT NULL,
	"summary" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prediction_t15_batch_request_uq" UNIQUE("run_id","request_id"),
	CONSTRAINT "prediction_t15_batch_run_id_uq" UNIQUE("run_id","id")
);
--> statement-breakpoint
CREATE TABLE "prediction_t15_register" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"archive_id" uuid NOT NULL,
	"protocol_hash" text NOT NULL,
	"protocol" jsonb NOT NULL,
	"report_hash" text NOT NULL,
	"mode" text NOT NULL,
	"blockers" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prediction_t15_register_run_uq" UNIQUE("run_id"),
	CONSTRAINT "prediction_t15_register_mode_valid" CHECK ("prediction_t15_register"."mode" IN ('REPLAY','PROSPECTIVE_CANDIDATE'))
);
--> statement-breakpoint
CREATE TABLE "prediction_t15_signature" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor" text NOT NULL,
	"statement" text NOT NULL,
	"report_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prediction_t15_signature_kind_uq" UNIQUE("batch_id","kind"),
	CONSTRAINT "prediction_t15_signature_request_uq" UNIQUE("run_id","request_id"),
	CONSTRAINT "prediction_t15_signature_kind_valid" CHECK ("prediction_t15_signature"."kind" IN ('TECHNICAL','BUSINESS')),
	CONSTRAINT "prediction_t15_signature_statement_valid" CHECK (length(trim("prediction_t15_signature"."statement")) BETWEEN 10 AND 2000)
);
--> statement-breakpoint
ALTER TABLE "prediction_observation" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "prediction_observation" ADD COLUMN "details" jsonb;--> statement-breakpoint
ALTER TABLE "prediction_t15_batch" ADD CONSTRAINT "prediction_t15_batch_run_id_prediction_t15_register_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prediction_t15_register"("run_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prediction_t15_batch" ADD CONSTRAINT "prediction_t15_batch_observation_run_id_prediction_run_id_fk" FOREIGN KEY ("observation_run_id") REFERENCES "public"."prediction_run"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prediction_t15_batch" ADD CONSTRAINT "prediction_t15_batch_run_id_archive_id_prediction_archive_run_id_id_fk" FOREIGN KEY ("run_id","archive_id") REFERENCES "public"."prediction_archive"("run_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prediction_t15_register" ADD CONSTRAINT "prediction_t15_register_run_id_prediction_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prediction_run"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prediction_t15_register" ADD CONSTRAINT "prediction_t15_register_run_id_archive_id_prediction_archive_run_id_id_fk" FOREIGN KEY ("run_id","archive_id") REFERENCES "public"."prediction_archive"("run_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prediction_t15_signature" ADD CONSTRAINT "prediction_t15_signature_run_id_batch_id_prediction_t15_batch_run_id_id_fk" FOREIGN KEY ("run_id","batch_id") REFERENCES "public"."prediction_t15_batch"("run_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prediction_t15_batch_date_idx" ON "prediction_t15_batch" USING btree ("run_id","created_at");--> statement-breakpoint
ALTER TABLE "prediction_observation" ADD CONSTRAINT "prediction_observation_run_id_batch_id_prediction_t15_batch_run_id_id_fk" FOREIGN KEY ("run_id","batch_id") REFERENCES "public"."prediction_t15_batch"("run_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prediction_observation" ADD CONSTRAINT "prediction_observation_batch_event_uq" UNIQUE("batch_id","event_id");
--> statement-breakpoint

DO $$ DECLARE item text; BEGIN
 FOREACH item IN ARRAY ARRAY['prediction_review','prediction_t15_register','prediction_t15_batch','prediction_t15_signature'] LOOP
  EXECUTE format('DROP TRIGGER IF EXISTS prediction_frozen ON %I',item);
  EXECUTE format('CREATE TRIGGER prediction_frozen BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION prediction_reject_frozen_change()',item);
  EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC',item);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'powerbi_reader') THEN
   EXECUTE format('REVOKE ALL ON TABLE %I FROM powerbi_reader',item);
  END IF;
 END LOOP;
END $$;

--> statement-breakpoint
ALTER TABLE prediction_t15_batch ADD CONSTRAINT prediction_t15_batch_report_uq UNIQUE (run_id,report_hash);
