import { redirect } from 'next/navigation';
import { Form } from '@/components/Form';
import { passwordsAllowed, ssoEnabled } from '@/lib/oidc.ts';
import { currentUser } from '@/lib/session.ts';

const DEMO = [['engineer', 'Engineer'], ['reviewer', 'Reviewer'], ['pm', 'Project manager'], ['customer', 'Customer'], ['auditor', 'Auditor'], ['admin', 'Administrator'], ['platform', 'Platform administrator'], ['outsider', 'Engineer, other customer']];

export default async function Login({ searchParams }: { searchParams: Promise<{ sso?: string }> }) {
  if (await currentUser()) redirect('/');
  // Sends the demo password to the page, so only under "next dev", which package.json binds to this computer.
  const demoPassword = process.env.NODE_ENV === 'development' ? process.env.DEMO_PASSWORD : undefined;
  return (
    <div className="login"><div className="panel">
      <h1>Sign in</h1>
      <p className="muted" style={{ marginBottom: 14 }}>Schneider Electric · Engineering Comment Platform</p>
      {(await searchParams).sso === 'failed' && <p className="alert" role="alert">Single sign-on did not succeed. Try again, or ask an administrator whether you have an account here.</p>}
      {ssoEnabled() && <p><a className="btn main" href="/api/sso/start">Sign in with your company account</a></p>}
      {demoPassword && passwordsAllowed() && (
        <>
          <p>Choose a demo user:</p>
          <div className="row end">{DEMO.map(([login, name]) => <Form key={login} to="login" fixed={{ email: `${login}@demo.test`, password: demoPassword }} submit={name} busy="Signing in" tone="plain" />)}</div>
          <p className="muted" style={{ marginTop: 18 }}>Or sign in with an email and password:</p>
        </>
      )}
      {passwordsAllowed() && <Form to="login" submit="Sign in" busy="Signing in">
        <label>Email<input name="email" type="email" autoComplete="username" required /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
      </Form>}
    </div></div>
  );
}
