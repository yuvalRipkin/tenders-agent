// Runs before every test file. Tests must not reach the network: a connection could be
// a paid model call, a message to someone outside the project, or a request to mr.gov.il.
// Loopback is blocked too, because an HTTP proxy often listens there.
import net from 'node:net';

const KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'GOOGLE_API_KEY', 'TELEGRAM_BOT_TOKEN', 'LANGSMITH_API_KEY'];

if (process.env['CI']) {
  const present = KEYS.filter((name) => process.env[name]);
  if (present.length > 0) {
    throw new Error(`CI must not hold model, Telegram or LangSmith credentials, but found: ${present.join(', ')}`);
  }
}

net.Socket.prototype.connect = function blockedConnect(): never {
  throw new Error('Network access is blocked in tests. Use a saved page or a fake model.');
};
