# Staging test mailbox (F8)

Staging sends real email (`ADMIN_NOTIFY_ENABLED=true`), but its allowlist names only `libreros-lab.invalid`, so every
email of a real address is logged `skipped` and nobody can see one arrive. This guide lets one mailbox the lab controls
receive staging's emails, and nobody else, so each kind of email is checked end to end before the first client.

`ADMIN_NOTIFY_ALLOW` takes domains (every address of the domain) and, since this change, whole addresses (that one
mailbox only). Use whole addresses: staging's database also holds real people of common domains, and a domain entry
would email them.

## 1. Choose the mailboxes

Two addresses the lab controls, never a client's or a colleague's: one acts as lab staff, one as a client member.
A provider with plus addressing gives both from one inbox (`name+staff@…`, `name+client@…`). Never write them in the
repository, a test, a screenshot or a pull request.

## 2. Allow them on staging only

1. In the staging Admin's environment file (keep a dated copy first), set
   `ADMIN_NOTIFY_ALLOW=libreros-lab.invalid,<staff address>,<client address>`.
2. Restart the staging Admin. Production is not touched.
3. Admin → Notifications → send log: every new row for another address still says `skipped` ("Not on
   ADMIN_NOTIFY_ALLOW").

## 3. Give them people in a synthetic client

- From People, invite `<staff address>` as an Operator and `<client address>` as a Client admin of a synthetic client.
  The two invitation emails are the first check (subject and "Activate your account" link to the staging Admin).
- Accept both invitations; then People → Send activation email to a third, never-signed-in synthetic account with one
  of the addresses, if one is wanted.
- Admin → Notifications: the defaults differ per kind (a shipment received goes to Admins, a failed gate to the step's
  owner, an acquired batch to Operators). For the check, tick Operator on every staff row below, make the staff address
  the owner of the step whose gate will fail, and see that each client row reaches the client's admins. Put the matrix
  back afterwards.

## 4. One real email of each kind

Do them in this order on one synthetic order; tick each when the mailbox has it and the send log says `sent`.

| Kind | How to trigger it on staging | Who gets it |
| --- | --- | --- |
| Invitation (account) | People → Invite | the invited address |
| Activation (account) | People → Send activation email | that account |
| order_requested | As the client admin, request an order | staff |
| request_answered | Accept the request (decline shows the lab's reason) | client |
| shipment_received | Receive shipment for the order | staff, client |
| gate_failed | Check in a tube as not intact, or record an injection Failed | staff |
| batch_acquired | Mark the order's batch acquired | staff, client |
| files_shared | Show a file to the client (one grouped email about 5 minutes later, from the outbox timer) | client |
| dataset_released | Release a dataset (two signatures) | staff, client |
| dataset_withdrawn | Withdraw it, with a reason | staff, client |
| access_requested | Submit the public Request access form with the client address | staff (Owner, Admin) |
| Access declined | Decline that request, with a note | the requester |
| results_missing | Only after an acquired order has no results TXT for the set days: run the results check | staff |
| clinical_workbook_changed | Only with a clinical workbook syncing to staging | staff |

Not on the allowlist: "Reset your password" is sent by the authentication service through its own SMTP (template
`frontends/admin/auth-email/recovery.html`). Check it apart with Forgot password, and check that it only reaches the
address asked for.

## 5. What to look at in each email

- It arrived once (a second copy of the same event is the accepted deploy case in
  `frontends/deploy/notification-outbox/README.md`, nothing else).
- Its links open the staging Admin or Nexo, signed in as that person, on the right order.
- A client email names no other client, no patient code and no lab note.

## 6. Back to normal

Set `ADMIN_NOTIFY_ALLOW=libreros-lab.invalid` again and restart the staging Admin, or keep the two addresses for the
next release check.
