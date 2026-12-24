import React from 'react';

export const permissionLabels={ask:'禁止执行',execute:'询问执行',free:'自由执行'};

export function PermissionSelect({ value, change }) {
  return <select className="permission-select" aria-label="执行权限" title="禁止执行仅查看，询问执行逐项确认，自由执行按当前会话授权直接操作和发送资料。"
    value={value || 'ask'} onChange={event=>change?.(event.target.value)}>
    {Object.entries(permissionLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}
  </select>;
}
