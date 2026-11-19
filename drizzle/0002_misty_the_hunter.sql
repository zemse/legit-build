CREATE TABLE IF NOT EXISTS "build_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"project_id" text NOT NULL,
	"tag" text NOT NULL,
	"os_arch" text NOT NULL,
	"recipe_repo_commit" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"artifact_hash" text,
	"official_hash" text,
	"expected_hash" text,
	"run_url" text,
	"log_url" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "build_runs" ADD CONSTRAINT "build_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "build_runs_release_idx" ON "build_runs" USING btree ("project_id","tag","os_arch") WHERE "build_runs"."kind" = 'release';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_runs_project_idx" ON "build_runs" USING btree ("project_id","tag");