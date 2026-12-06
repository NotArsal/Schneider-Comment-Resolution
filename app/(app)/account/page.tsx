import { Form } from '@/components/Form';
import { Section } from '@/components/ui';
import { requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

export default async function Account() {
  const u = await requireUser();
  return (
    <>
      <div className="title"><h1>{u.name}</h1><span className="muted">{u.email}, {label(u.role)}</span></div>
      <div style={{ maxWidth: 480 }}><Section title="Change your password">
        <p className="muted">You will be signed out everywhere and can sign in with the new password.</p>
        <Form to="account/password" submit="Change password" busy="Changing">
          <label>Current password<input name="current" type="password" required autoComplete="current-password" /></label>
          <label>New password (12 characters or more)<input name="next" type="password" required minLength={12} autoComplete="new-password" /></label>
          <label>New password again<input name="repeat" type="password" required minLength={12} autoComplete="new-password" /></label>
        </Form>
      </Section></div>
    </>
  );
}
