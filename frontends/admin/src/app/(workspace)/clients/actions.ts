"use server";

import { revalidatePath } from "next/cache";
import { redirectAfterAction } from "@/lib/action-redirect";
import { archiveClient, createClient, DataError, setClientMembersPrepare, setClientNexoAccess, updateClient } from "@/lib/data/clients";
import { setClinicalSource } from "@/lib/data/clinical-source";
import { getAppSession } from "@/lib/session";

export type ClientActionState = { error?: string };
const value = (form: FormData, key: string) => String(form.get(key) ?? "");
async function authorize() {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
}
function input(form: FormData) {
  return { name: value(form, "name"), kind: value(form, "kind"), billingMethod: value(form, "billingMethod") || null,
    notes: value(form, "notes") || null, actorId: value(form, "actor") || undefined };
}
export async function createClientAction(_previous: ClientActionState, form: FormData): Promise<ClientActionState> {
  await authorize();
  let id: string;
  try { id = await createClient(input(form)); }
  catch (error) { if (error instanceof DataError) return { error: error.message }; throw error; }
  revalidatePath("/clients");
  return redirectAfterAction(`/clients/${encodeURIComponent(id)}?created=1`);
}
export async function updateClientAction(_previous: ClientActionState, form: FormData): Promise<ClientActionState> {
  await authorize();
  const clientId = value(form, "clientId");
  try { await updateClient({ ...input(form), clientId }); }
  catch (error) { if (error instanceof DataError) return { error: error.message }; throw error; }
  revalidatePath("/clients");
  revalidatePath(`/clients/${encodeURIComponent(clientId)}`);
  return redirectAfterAction(`/clients/${encodeURIComponent(clientId)}?saved=1`);
}
export async function archiveClientAction(_previous: ClientActionState, form: FormData): Promise<ClientActionState> {
  await authorize();
  const clientId = value(form, "clientId");
  try { await archiveClient({ clientId, reason: value(form, "reason"), actorId: value(form, "actor") || undefined }); }
  catch (error) { if (error instanceof DataError) return { error: error.message }; throw error; }
  revalidatePath("/clients");
  revalidatePath(`/clients/${encodeURIComponent(clientId)}`);
  return redirectAfterAction("/clients?archived=1");
}
export async function setNexoAccessAction(_previous: ClientActionState, form: FormData): Promise<ClientActionState> {
  await authorize();
  const clientId = value(form, "clientId");
  const enabled = value(form, "enabled") === "true";
  try { await setClientNexoAccess({ clientId, enabled, actorId: value(form, "actor") || undefined }); }
  catch (error) { if (error instanceof DataError) return { error: error.message }; throw error; }
  revalidatePath(`/clients/${encodeURIComponent(clientId)}`);
  return redirectAfterAction(`/clients/${encodeURIComponent(clientId)}?nexo=${enabled ? "on" : "off"}`);
}
export async function setMembersPrepareAction(_previous: ClientActionState, form: FormData): Promise<ClientActionState> {
  await authorize();
  const clientId = value(form, "clientId");
  const enabled = value(form, "enabled") === "true";
  try { await setClientMembersPrepare({ clientId, enabled, actorId: value(form, "actor") || undefined }); }
  catch (error) { if (error instanceof DataError) return { error: error.message }; throw error; }
  revalidatePath(`/clients/${encodeURIComponent(clientId)}`);
  return redirectAfterAction(`/clients/${encodeURIComponent(clientId)}?prepare=${enabled ? "on" : "off"}`);
}
// "Clinical metadata source" on the client page (0047): the hospital workbook's SharePoint site and file GUID, and the
// hourly sync on or off. Lab Owner or Admin (admin.set_client_clinical_source checks the role again).
export async function setClinicalSourceAction(_previous: ClientActionState, form: FormData): Promise<ClientActionState> {
  await authorize();
  const clientId = value(form, "clientId");
  const enabled = value(form, "enabled") === "on" || value(form, "enabled") === "true";
  try { await setClinicalSource(clientId, { site: value(form, "site"), fileId: value(form, "fileId"), enabled }); }
  catch (error) { if (error instanceof DataError) return { error: error.message }; throw error; }
  revalidatePath(`/clients/${encodeURIComponent(clientId)}`);
  revalidatePath(`/clients/${encodeURIComponent(clientId)}/clinical`);
  return redirectAfterAction(`/clients/${encodeURIComponent(clientId)}?source=${enabled ? "on" : "off"}#clinical-source`);
}
