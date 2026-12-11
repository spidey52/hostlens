CREATE TABLE "batches" (
	"server_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"ts" bigint NOT NULL,
	CONSTRAINT "batches_server_id_id_pk" PRIMARY KEY("server_id","id")
);
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_server_id_agent_id_pk";--> statement-breakpoint
-- the same event twice (same server, time, service and kind) is one row from now on: keep the first copied
DELETE FROM "events" e USING "events" d WHERE e."server_id" = d."server_id" AND e."ts" = d."ts" AND e."svc" = d."svc" AND e."event" = d."event" AND e."agent_id" > d."agent_id";--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_server_id_ts_svc_event_pk" PRIMARY KEY("server_id","ts","svc","event");--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "requests_imported" bigint;--> statement-breakpoint
-- older agents said in their info when they had imported their old nginx logs
UPDATE "servers" SET "requests_imported" = ("info"->>'requestsImported')::bigint WHERE "info"->>'requestsImported' ~ '^[0-9]{10,16}$';--> statement-breakpoint
ALTER TABLE "batches" ADD CONSTRAINT "batches_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "batches_ts" ON "batches" USING btree ("ts");--> statement-breakpoint
ALTER TABLE "events" DROP COLUMN "agent_id";