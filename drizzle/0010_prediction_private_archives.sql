CREATE TABLE "prediction_archive" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prediction_archive_run_kind_uq" UNIQUE("run_id","kind"),
	CONSTRAINT "prediction_archive_run_id_uq" UNIQUE("run_id","id")
);

--> statement-breakpoint
CREATE TABLE "prediction_archive_chunk" (
	"archive_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"ciphertext" text NOT NULL,
	CONSTRAINT "prediction_archive_chunk_archive_id_seq_pk" PRIMARY KEY("archive_id","seq"),
	CONSTRAINT "prediction_archive_seq_nonnegative" CHECK ("prediction_archive_chunk"."seq" >= 0)
);

--> statement-breakpoint
CREATE TABLE "prediction_event" (
	"run_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"client_id" text NOT NULL,
	"invoice_date" date NOT NULL,
	"attributes" jsonb NOT NULL,
	CONSTRAINT "prediction_event_run_id_event_id_pk" PRIMARY KEY("run_id","event_id")
);

--> statement-breakpoint
CREATE TABLE "prediction_event_scenario" (
	"run_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"scenario" text NOT NULL,
	"invoice_id" text,
	"invoice_line_id" text,
	"source_key" text,
	"currency" text,
	"base_amount_ex_vat" numeric(18, 2),
	"source_expected_payment_date" date,
	CONSTRAINT "prediction_event_scenario_run_id_event_id_scenario_pk" PRIMARY KEY("run_id","event_id","scenario")
);

--> statement-breakpoint
CREATE TABLE "prediction_observation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"observed_paid_date" date,
	"matched_invoice_id" text,
	"evidence_archive_id" uuid NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

--> statement-breakpoint
CREATE TABLE "prediction_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"scope_id" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closing_date" date NOT NULL,
	"contract_version" text NOT NULL,
	"model_version" text NOT NULL,
	"rules_version" text NOT NULL,
	"feature_version" text NOT NULL,
	"identity_version" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"prepared_hash" text NOT NULL,
	"state" text DEFAULT 'PREPARED' NOT NULL,
	"publication_authorized" boolean DEFAULT false NOT NULL,
	"retention_mode" text DEFAULT 'MANUAL_HOLD' NOT NULL,
	CONSTRAINT "prediction_run_scope_key_uq" UNIQUE("scope_id","idempotency_key"),
	CONSTRAINT "prediction_run_no_publication" CHECK ("prediction_run"."publication_authorized" = false),
	CONSTRAINT "prediction_run_manual_hold" CHECK ("prediction_run"."retention_mode" = 'MANUAL_HOLD')
);

--> statement-breakpoint
CREATE TABLE "prediction_snapshot" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"archive_id" uuid NOT NULL,
	"dataset_id" uuid NOT NULL,
	"source_sha256" text NOT NULL,
	"row_count" integer NOT NULL,
	"extracted_at" timestamp with time zone NOT NULL,
	"provenance" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prediction_snapshot_run_kind_uq" UNIQUE("run_id","kind"),
	CONSTRAINT "prediction_snapshot_rows_nonnegative" CHECK ("prediction_snapshot"."row_count" >= 0)
);

--> statement-breakpoint
ALTER TABLE "prediction_archive" ADD CONSTRAINT "prediction_archive_run_id_prediction_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prediction_run"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "prediction_archive_chunk" ADD CONSTRAINT "prediction_archive_chunk_archive_id_prediction_archive_id_fk" FOREIGN KEY ("archive_id") REFERENCES "public"."prediction_archive"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "prediction_event" ADD CONSTRAINT "prediction_event_run_id_prediction_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prediction_run"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "prediction_event_scenario" ADD CONSTRAINT "prediction_event_scenario_run_id_event_id_prediction_event_run_id_event_id_fk" FOREIGN KEY ("run_id","event_id") REFERENCES "public"."prediction_event"("run_id","event_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "prediction_observation" ADD CONSTRAINT "prediction_observation_run_id_event_id_prediction_event_run_id_event_id_fk" FOREIGN KEY ("run_id","event_id") REFERENCES "public"."prediction_event"("run_id","event_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "prediction_observation" ADD CONSTRAINT "prediction_observation_run_id_evidence_archive_id_prediction_archive_run_id_id_fk" FOREIGN KEY ("run_id","evidence_archive_id") REFERENCES "public"."prediction_archive"("run_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "prediction_snapshot" ADD CONSTRAINT "prediction_snapshot_run_id_prediction_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prediction_run"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "prediction_snapshot" ADD CONSTRAINT "prediction_snapshot_run_id_archive_id_prediction_archive_run_id_id_fk" FOREIGN KEY ("run_id","archive_id") REFERENCES "public"."prediction_archive"("run_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "prediction_run_scope_date_idx" ON "prediction_run" USING btree ("scope_id","closing_date");

--> statement-breakpoint


CREATE OR REPLACE FUNCTION prediction_reject_frozen_change() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'PREDICTION_FROZEN_RECORD';
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION prediction_protect_run() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'PREDICTION_RUN_RETENTION_HOLD'; END IF;
  IF (to_jsonb(OLD) - 'state') IS DISTINCT FROM (to_jsonb(NEW) - 'state') THEN
    RAISE EXCEPTION 'PREDICTION_FROZEN_RUN';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DO $$ DECLARE item text; BEGIN
  FOREACH item IN ARRAY ARRAY['prediction_archive','prediction_archive_chunk','prediction_snapshot','prediction_event','prediction_event_scenario','prediction_observation'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS prediction_frozen ON %I', item);
    EXECUTE format('CREATE TRIGGER prediction_frozen BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION prediction_reject_frozen_change()', item);
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', item);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'powerbi_reader') THEN
      EXECUTE format('REVOKE ALL ON TABLE %I FROM powerbi_reader', item);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS prediction_frozen_run ON prediction_run;
--> statement-breakpoint
CREATE TRIGGER prediction_frozen_run BEFORE UPDATE OR DELETE ON prediction_run
FOR EACH ROW EXECUTE FUNCTION prediction_protect_run();
--> statement-breakpoint
REVOKE ALL ON TABLE prediction_run FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'powerbi_reader') THEN
    REVOKE ALL ON TABLE prediction_run FROM powerbi_reader;
  END IF;
END $$;
--> statement-breakpoint
