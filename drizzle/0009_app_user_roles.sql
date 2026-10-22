CREATE TABLE "app_user" (
	"email" text PRIMARY KEY NOT NULL,
	"name" text,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL
);
--> statement-breakpoint
-- Premier administrateur : sans lui, personne ne pourrait ouvrir la gestion des accès.
INSERT INTO "app_user" ("email", "name", "role", "created_by", "updated_by") VALUES ('marcel.razafi@bios-expertise.com', 'Marcel Razafi', 'admin', 'migration', 'migration') ON CONFLICT ("email") DO NOTHING;
