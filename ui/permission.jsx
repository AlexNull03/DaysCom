import React from 'react';

export const permissionLabels={ask:'禁止执行',execute:'询问执行',free:'自由执行'};

export function PermissionSelect({ value, change }) {
  return <select className="permission-select" aria-label="执行权限" title="自由执行：授权工作区和场景内的普通操作无需再次确认；外发、删除等另有约束。"
    value={value || 'ask'} onChange={event=>change?.(event.target.value)}>
    {Object.entries(permissionLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}
  </select>;
}
