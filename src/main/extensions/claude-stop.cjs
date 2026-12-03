'use strict';

function markImmediateStop(adapter, sessionId, session) {
  if (!adapter || !session || session.status !== 'running') return false;
  session.status = 'waiting_input';
  adapter.emit?.('status-change', sessionId, 'waiting_input');
  return true;
}

module.exports = { markImmediateStop };
