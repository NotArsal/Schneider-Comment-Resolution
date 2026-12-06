import Link from 'next/link';
import { Form } from '@/components/Form';
import { Empty, Section, time } from '@/components/ui';
import { listNotifications } from '@/lib/notify.ts';
import { requireUser } from '@/lib/session.ts';

export default async function Inbox() {
  const u = await requireUser();
  const items = await listNotifications(u);
  const unread = items.filter((n) => !n.read_at).length;
  return (
    <>
      <div className="title"><h1>Inbox</h1><span className="muted">{unread ? `${unread} unread` : 'Nothing unread'}</span>{unread > 0 && <div className="push"><Form to="notifications" submit="Mark all as read" tone="plain" /></div>}</div>
      <Section title="Latest">
        {items.length === 0 && <Empty>You will see assignments, questions, approvals and returns here.</Empty>}
        <ul className="todo">{items.map((n) => (
          <li key={n.id} className={n.read_at ? 'read' : ''}><div className="notice">
            <Link href={n.link}><span>{n.message}</span><span className="muted">{n.sender}{n.code && `, ${n.code}`}, {time(n.created_at)} UTC</span></Link>
            {!n.read_at && <Form to="notifications" fixed={{ id: n.id }} submit="Mark as read" tone="plain" />}
          </div></li>))}</ul>
      </Section>
    </>
  );
}
