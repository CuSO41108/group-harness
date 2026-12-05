const prompts = [
  { step: 1, scope: 'proj_double12', input: '双12审核 SLA 是多久？' },
  { step: 2, scope: 'proj_feed_opt', input: '信息流灰度熔断阈值是多少？' },
  { step: 3, scope: 'proj_feed_opt', input: '信息流首屏频控上限是多少？' },
  { step: 4, scope: 'proj_double12', input: '双12审核 SLA 是多久？' },
  { step: 5, scope: 'proj_double12', input: '今年双12返点补贴上限是多少？' },
  { step: 6, scope: 'proj_double12', input: '双12审核 SLA 是多久？' },
];
const chat = { scope: 'proj_feed_opt', group_name: '信息流灰度群', sender: '值班同学',
  text: '信息流灰度熔断阈值从 0.3% 调整为 0.5%，尚未确认。' };

export const demoPresets = (scopes: string[]) => ({
  prompts: prompts.filter(prompt => scopes.includes(prompt.scope)),
  chat: scopes.includes(chat.scope) ? chat : null,
});
