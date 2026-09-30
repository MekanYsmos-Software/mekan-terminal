import { describe, expect, it, vi } from 'vitest';
import { JsonLineRpcPeer } from './json-rpc';

describe('JsonLineRpcPeer', () => {
  it('frames requests and resolves responses received in split chunks', async () => {
    const writes: string[] = [];
    const peer = new JsonLineRpcPeer({ write: (line) => writes.push(line) });
    const result = peer.request<{ ok: boolean }>('thread/start', { cwd: 'C:\\Project' });

    expect(JSON.parse(writes[0])).toMatchObject({ id: 1, method: 'thread/start' });
    peer.feed('{"id":1,"res');
    peer.feed('ult":{"ok":true}}\n');

    await expect(result).resolves.toEqual({ ok: true });
  });

  it('routes notifications and server requests separately', () => {
    const onNotification = vi.fn();
    const onServerRequest = vi.fn();
    const peer = new JsonLineRpcPeer({ write: vi.fn(), onNotification, onServerRequest });

    peer.feed('{"method":"turn/started","params":{"threadId":"t"}}\n');
    peer.feed('{"id":"approval-1","method":"item/commandExecution/requestApproval","params":{}}\n');

    expect(onNotification).toHaveBeenCalledWith('turn/started', { threadId: 't' });
    expect(onServerRequest).toHaveBeenCalledWith('approval-1', 'item/commandExecution/requestApproval', {});
  });

  it('reports malformed messages without stopping later frames', () => {
    const onProtocolError = vi.fn();
    const onNotification = vi.fn();
    const peer = new JsonLineRpcPeer({ write: vi.fn(), onProtocolError, onNotification });

    peer.feed('not-json\n{"method":"warning","params":{"message":"still alive"}}\n');

    expect(onProtocolError).toHaveBeenCalledTimes(1);
    expect(onNotification).toHaveBeenCalledTimes(1);
  });

  it('correlates a synchronous response written by a fake process', async () => {
    let peer!: JsonLineRpcPeer;
    peer = new JsonLineRpcPeer({
      write: (line) => {
        const request = JSON.parse(line) as { id: number };
        peer.feed(`${JSON.stringify({ id: request.id, result: 'ready' })}\n`);
      },
    });

    await expect(peer.request('initialize', {})).resolves.toBe('ready');
  });

  it('rejects every pending request when closed', async () => {
    const peer = new JsonLineRpcPeer({ write: vi.fn() });
    const pending = peer.request('initialize', {});
    peer.close(new Error('process exited'));

    await expect(pending).rejects.toThrow('process exited');
  });
});
