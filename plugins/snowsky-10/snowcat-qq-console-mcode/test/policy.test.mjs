import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePolicy } from '../miniapp/node/server.mjs';

const privateEv = (userId) => ({ post_type: 'message', message_type: 'private', user_id: userId });
const groupEv = (groupId, userId = 10001) => ({ post_type: 'message', message_type: 'group', group_id: groupId, user_id: userId });

test('私聊按 friend: 键匹配 allow / deny，不被其他键影响', () => {
  const contacts = { 'friend:10001': 'allow', 'friend:10002': 'deny', 'group:20001': 'deny', 'private:10001': 'deny' };
  assert.equal(resolvePolicy(privateEv(10001), contacts), 'allow');
  assert.equal(resolvePolicy(privateEv(10002), contacts), 'deny');
  assert.equal(resolvePolicy(privateEv(10003), contacts), '');
  assert.equal(resolvePolicy(privateEv(10001), { 'private:10001': 'deny' }), '');
});

test('群聊按 group: 键匹配 allow / deny，发送者的好友策略不干扰群聊', () => {
  const contacts = { 'group:20001': 'allow', 'group:20002': 'deny', 'friend:10001': 'deny', 'private:20001': 'deny' };
  assert.equal(resolvePolicy(groupEv(20001), contacts), 'allow');
  assert.equal(resolvePolicy(groupEv(20002), contacts), 'deny');
  assert.equal(resolvePolicy(groupEv(20003), contacts), '');
});

test('无策略或联系人表缺失时返回空', () => {
  assert.equal(resolvePolicy(privateEv(10001), {}), '');
  assert.equal(resolvePolicy(groupEv(20001), undefined), '');
});
