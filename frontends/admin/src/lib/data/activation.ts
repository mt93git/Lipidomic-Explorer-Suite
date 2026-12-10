import "server-only";
import { sendActivationEmail, sendDeclineEmail, sendInvitationEmail, type ActivationDeps, type DeclineMail, type EmailOutcome } from "../activation";
import { getEnvironment } from "../environment";
import { DEMO_OFF_REASON } from "../notifications";
import { targetLabel, type PersonKind } from "../people";
import { labRoleKey } from "../roles";
import { requireWorkspace } from "../session";
import { createAdminClient } from "../supabase/server";
import { createServiceClient } from "../supabase/service";
import { mailDeps } from "./notifications";
import { DataError, demoActorOf, listPeople, previewInvitation } from "./people";

// The server side of the account emails (activation.ts, 0029). Both are sent while the action runs (Resend answers
// within 5 s or the send counts as failed), because People shows at once whether the email went. Live: Resend and the
// service role's log insert (mailDeps), GoTrue's generate_link with the service role, and the audit row with the
// sender's own token. The demo sends nothing and makes no link: it logs a skipped row to the browser's demo log.
// 0086 (ASTR1): the invitation and activation emails stay out of admin.notification_outbox. The invitation's link
// carries its token, which the database keeps only as a digest (0015 admin.token_digest): queueing the email would
// store the bearer secret in another table. The activation email commits nothing before it is sent (generate_link makes
// a one-time token, and the audit row is written only after a sent email), so a stop loses no event: the Owner sees the
// failure and sends again. 0087: the access declined email goes through the outbox, by reference (the lab's note is
// kept with the request and read, with the address, when it is sent: lib/activation.ts runDeclineRow); emailDecline
// below is the example workspace's, which sends nothing.
const live = () => !getEnvironment().mock;
type Outcome = EmailOutcome & { email: string };

// Who sends, as the email names them, and their lab role: the signed-in person live, the chosen demo person in the demo.
async function sender(actorId?: string) {
  const session = await requireWorkspace("staff");
  if (!live()) {
    const person = demoActorOf(session, actorId);
    return { name: person.name, role: person.role as string };
  }
  // session-model.ts falls back to "Admin user" when the account has no name.
  return { name: session.displayName && session.displayName !== "Admin user" ? session.displayName : "The Libreros Lab", role: labRoleKey(session.role) as string | null };
}

// Right after create_invitation (or approve_access_request) returned the token: the welcome email with its link.
// Never throws; null when the invitation cannot be read back (the screen then says it was not emailed).
export async function emailInvitation(token: string, labStaff: boolean, actorId?: string): Promise<Outcome | null> {
  try {
    const invitation = await previewInvitation(token);
    if (!invitation) return null;
    const { name } = await sender(actorId);
    const outcome = await sendInvitationEmail({ inviter: name, target: invitation.target, labStaff, token, email: invitation.email, clientId: null }, mailDeps());
    return { ...outcome, email: invitation.email };
  } catch (error) {
    console.error(`[account email] invitation: not sent (${error instanceof Error ? error.message : error})`);
    return null;
  }
}

// Right after decline_access_request (0069, risk 34): the short answer to the requester. Never throws; null when the
// request has no email any more (erased).
export async function emailDecline(request: DeclineMail & { email: string | null }): Promise<Outcome | null> {
  if (!request.email) return null;
  try {
    return { ...await sendDeclineEmail({ ...request, email: request.email }, mailDeps()), email: request.email };
  } catch (error) {
    console.error(`[account email] access declined: not sent (${error instanceof Error ? error.message : error})`);
    return null;
  }
}

function liveActivationDeps(): ActivationDeps {
  return {
    ...mailDeps(),
    generateLink: async email => {
      const service = createServiceClient();
      if (!service) throw new Error("this server has no service key");
      // Admin generate_link only makes the link: GoTrue sends no email of its own.
      const { data, error } = await service.auth.admin.generateLink({ type: "recovery", email });
      const hash = data?.properties?.hashed_token;
      if (error || !hash) throw new Error(`GoTrue answered ${error?.status ?? "without a link"}`);
      return hash;
    },
    audit: async userId => {
      const client = await createAdminClient();
      if (!client) throw new Error("no session");
      const { error } = await client.schema("admin").rpc("record_activation_email", { p_user_id: userId });
      if (error) throw new Error(`record_activation_email failed (${error.code ?? "no code"})`);
    },
  };
}
const demoActivationDeps = (): ActivationDeps => ({
  ...mailDeps(),
  generateLink: async () => { throw new Error(DEMO_OFF_REASON); },
  audit: async () => undefined,
});

// "Send activation email" on a People row (kind + id = the membership row).
export async function sendActivation(input: { kind: PersonKind; id: string; actorId?: string }): Promise<Outcome> {
  const who = await sender(input.actorId);
  const person = (await listPeople()).people.find(item => item.kind === input.kind && item.id === input.id);
  if (!person) throw new DataError("This person is no longer listed in People.");
  const target = person.kind === "lab_staff" ? targetLabel({ labRole: person.role, clientRole: null })
    : targetLabel({ labRole: null, clientRole: person.role, clientName: person.clientName });
  return sendActivationEmail({ senderRole: who.role, sender: who.name, person: { ...person, target } }, live() ? liveActivationDeps() : demoActivationDeps());
}
