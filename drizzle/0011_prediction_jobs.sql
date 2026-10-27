CREATE TABLE "prediction_job" (
    "prepared_run_id" uuid,
    "available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"scope_id" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closing_date" date NOT NULL,
	"contract_version" text NOT NULL,
	"model_version" text NOT NULL,
	"rules_version" text NOT NULL,
	"feature_version" text NOT NULL,
	"identity_version" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"state" text DEFAULT 'QUEUED' NOT NULL,
	"progress_current" integer DEFAULT 0 NOT NULL,
	"progress_total" integer DEFAULT 5 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 2 NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"cancel_requested_at" timestamp with time zone,
	"error_code" text,
	CONSTRAINT "prediction_job_scope_key_uq" UNIQUE("scope_id","idempotency_key"),
	CONSTRAINT "prediction_job_state_valid" CHECK ("prediction_job"."state" IN ('QUEUED','EXTRACTING','VALIDATING','PREDICTING','CHECKING','COMPLETED','FAILED','CANCELLED')),
	CONSTRAINT "prediction_job_progress_valid" CHECK ("prediction_job"."progress_current" >= 0 AND "prediction_job"."progress_current" <= "prediction_job"."progress_total" AND "prediction_job"."progress_total" > 0),
	CONSTRAINT "prediction_job_attempts_valid" CHECK ("prediction_job"."attempts" >= 0 AND "prediction_job"."max_attempts" > 0)
);
--> statement-breakpoint
ALTER TABLE "prediction_job" ADD CONSTRAINT "prediction_job_prepared_run_id_prediction_run_id_fk" FOREIGN KEY ("prepared_run_id") REFERENCES "public"."prediction_run"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "prediction_result" (
	"run_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"scenario" text NOT NULL,
	"predicted_date_payment_expected" date,
	"source_expected_payment_date" date,
	"predicted_delay_days" double precision,
	"method" text,
	"status" text NOT NULL,
	"reason_codes" jsonb NOT NULL,
	"history_invoice_count" integer NOT NULL,
	"confidence" jsonb,
	"interval" jsonb,
	"model_version" text NOT NULL,
	"rules_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prediction_result_run_id_event_id_scenario_pk" PRIMARY KEY("run_id","event_id","scenario"),
	CONSTRAINT "prediction_result_status_valid" CHECK ("prediction_result"."status" IN ('ESTIMATED','REVIEW','UNAVAILABLE','OUT_OF_SCOPE')),
	CONSTRAINT "prediction_result_method_valid" CHECK ("prediction_result"."method" IS NULL OR "prediction_result"."method" IN ('CLIENT_MEDIAN','COX','RSF','APPROVED_FALLBACK')),
	CONSTRAINT "prediction_result_estimate_valid" CHECK (("prediction_result"."status" = 'ESTIMATED' AND "prediction_result"."predicted_date_payment_expected" IS NOT NULL AND "prediction_result"."predicted_delay_days" IS NOT NULL AND "prediction_result"."method" IS NOT NULL AND "prediction_result"."predicted_delay_days" >= 0)
        OR ("prediction_result"."status" <> 'ESTIMATED' AND "prediction_result"."predicted_date_payment_expected" IS NULL AND "prediction_result"."predicted_delay_days" IS NULL AND "prediction_result"."method" IS NULL AND "prediction_result"."confidence" IS NULL AND "prediction_result"."interval" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "prediction_result" ADD CONSTRAINT "prediction_result_run_id_prediction_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prediction_run"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prediction_result" ADD CONSTRAINT "prediction_result_run_id_event_id_scenario_prediction_event_scenario_run_id_event_id_scenario_fk" FOREIGN KEY ("run_id","event_id","scenario") REFERENCES "public"."prediction_event_scenario"("run_id","event_id","scenario") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prediction_job_claim_idx" ON "prediction_job" USING btree ("state","lease_expires_at","created_at");--> statement-breakpoint
CREATE INDEX "prediction_result_run_status_idx" ON "prediction_result" USING btree ("run_id","status");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION prediction_protect_job() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PREDICTION_JOB_RETENTION_HOLD';
  END IF;
  IF (to_jsonb(OLD) - ARRAY['prepared_run_id','available_at','state','progress_current','progress_total','updated_at','started_at','finished_at','heartbeat_at','lease_owner','lease_expires_at','attempts','cancel_requested_at','error_code'])
     IS DISTINCT FROM
     (to_jsonb(NEW) - ARRAY['prepared_run_id','available_at','state','progress_current','progress_total','updated_at','started_at','finished_at','heartbeat_at','lease_owner','lease_expires_at','attempts','cancel_requested_at','error_code']) THEN
    RAISE EXCEPTION 'PREDICTION_JOB_IDENTITY_FROZEN';
  END IF;
  IF OLD.prepared_run_id IS NOT NULL AND OLD.prepared_run_id IS DISTINCT FROM NEW.prepared_run_id THEN
    RAISE EXCEPTION 'PREDICTION_JOB_RUN_BINDING_FROZEN';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS prediction_protect_job ON prediction_job;
--> statement-breakpoint
CREATE TRIGGER prediction_protect_job BEFORE UPDATE OR DELETE ON prediction_job
FOR EACH ROW EXECUTE FUNCTION prediction_protect_job();
--> statement-breakpoint
DROP TRIGGER IF EXISTS prediction_frozen ON prediction_result;
--> statement-breakpoint
CREATE TRIGGER prediction_frozen BEFORE UPDATE OR DELETE ON prediction_result
FOR EACH ROW EXECUTE FUNCTION prediction_reject_frozen_change();
--> statement-breakpoint
REVOKE ALL ON TABLE prediction_job FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE prediction_result FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'powerbi_reader') THEN
    REVOKE ALL ON TABLE prediction_job FROM powerbi_reader;
    REVOKE ALL ON TABLE prediction_result FROM powerbi_reader;
  END IF;
END $$;
--> statement-breakpoint
