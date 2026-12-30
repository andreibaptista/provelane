import { add, decision, DECISIONS, DOUBTS, followUp, parseAnswers } from './doubts.mjs';
import { BRANCH } from './learn.mjs';
import { MARK } from './prove.mjs';

export function client({ repo, token, api = 'https://api.github.com' }) {
  return async (method, path, data) => {
    const r = await fetch(`${api}/repos/${repo}/${path}`, { method, body: data && JSON.stringify(data),
      headers: { ...(token && { authorization: `Bearer ${token}` }), accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'provelane' } });
    if (r.status === 404 && method === 'GET') return null;
    if (!r.ok) throw new Error(`GitHub answered ${r.status} to ${method} ${path}`);
    return r.json();
  };
}

// Keeps one comment per pull request up to date instead of adding a new one for every push.
export async function comment(call, pr, body) {
  for (let page = 1; page <= 10; page++) {
    const list = await call('GET', `issues/${pr}/comments?per_page=100&page=${page}`) || [];
    const mine = list.find(c => c.user?.type === 'Bot' && c.body?.startsWith(MARK));
    if (mine) return call('PATCH', `issues/comments/${mine.id}`, { body });
    if (list.length < 100) break;
  }
  return call('POST', `issues/${pr}/comments`, { body });
}

// Runs for a new comment. It never checks out or runs anything from the pull request; it only edits JSON and tasks.
export async function answerOnGitHub(call, event) {
  const answers = parseAnswers(event.comment?.body), pr = event.issue?.number;
  if (event.action !== 'created' || !event.issue?.pull_request || !answers.length) return 'Nothing to do.';
  const pull = await call('GET', `pulls/${pr}`), login = event.comment.user.login;
  if (pull?.head.ref !== BRANCH || pull.head.repo?.full_name !== event.repository.full_name) return 'This pull request has no questions.';
  // On a public repository anyone can comment, so the right to answer is the right to write.
  const access = await call('GET', `collaborators/${encodeURIComponent(login)}/permission`);
  if (!['admin', 'write'].includes(access?.permission)) return `${login} may not answer here.`;

  const get = async path => { const f = await call('GET', `contents/${path}?ref=${encodeURIComponent(BRANCH)}`); return f && { sha: f.sha, text: Buffer.from(f.content, 'base64').toString('utf8') }; };
  const put = async (path, text, message, old) => call('PUT', `contents/${path}`, { message, branch: BRANCH, content: Buffer.from(text).toString('base64'), sha: old?.sha });
  const doubts = JSON.parse((await get(DOUBTS))?.text || '[]'), old = await get(DECISIONS), done = [];
  let decisions = JSON.parse(old?.text || '[]');
  for (const { n, answer } of answers) {
    const d = doubts[n - 1];
    if (!d) { done.push(`- ${n}: there is no such question.`); continue; }
    decisions = add(decisions, decision(d, answer, login));
    const task = followUp(d, answer);
    if (task) await put(`.provelane/tasks/${task.name}`, task.text, `Add task from question ${n}`, await get(`.provelane/tasks/${task.name}`));
    done.push(`- ${n}: saved as **${answer}**${task ? `, with the task \`${task.name}\`` : ''}.`);
  }
  await put(DECISIONS, JSON.stringify(decisions, null, 2) + '\n', `Record answers from ${login}`, old);
  await call('POST', `issues/${pr}/comments`, { body: done.join('\n') });
  return done.join('\n');
}
