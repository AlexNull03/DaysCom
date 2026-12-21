import React from 'react';

export const permissionLabels={ask:'禁止执行',execute:'询问执行',free:'自由执行'};

export function PermissionSelect({ value, change }) {
  return <select className="permission-select" aria-label="执行权限" title="限定于授权工作区。外发、覆盖、移动、删除仍会确认。"
    value={value || 'ask'} onChange={event=>change?.(event.target.value)}>
    {Object.entries(permissionLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}
  </select>;
}
