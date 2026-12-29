-- System Health credential rows, 2026-12-28 (Seth). Run after add_system_health_phase2.sql.
-- Safe to re-run.
--
--   azure_graph_secret  relabeled: it is GRAPH_CLIENT_SECRET, used by the SharePoint
--                       cutsheet and project-file functions. It is NOT the Personal Ops
--                       email-triage secret (MS_GRAPH_CLIENT_SECRET), which is retiring.
--   tdsynnex_secret     does not expire. A revoked credential still shows up on the
--                       vendor.last_run check.
--
-- The credential_expiries trigger carries the new label into health_checks.

update public.credential_expiries
   set label = 'Azure app secret (SharePoint cutsheets and files)',
       notes = 'GRAPH_CLIENT_SECRET, used by sharepoint-cutsheet and sharepoint-project-files. Not the Personal Ops email secret (MS_GRAPH_CLIENT_SECRET). Rotate in Azure portal > App registrations > the Project Tools app > Certificates & secrets, then update the Supabase function secret GRAPH_CLIENT_SECRET.',
       updated_at = now()
 where key = 'azure_graph_secret';

update public.credential_expiries
   set expires = false,
       expires_at = null,
       notes = 'No expiry found on the TD SYNNEX credentials. Values live in the Supabase function secrets TDSYNNEX_CLIENT_ID / TDSYNNEX_CLIENT_SECRET. If they are ever revoked, the vendor sync''s Last price sync run check goes red.',
       updated_at = now()
 where key = 'tdsynnex_secret';
