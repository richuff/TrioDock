import React from 'react';
import { createRoot } from 'react-dom/client';

export function render(factory: (React: typeof import('react'), require: (name: string) => unknown, exports: Record<string,unknown>) => React.ElementType) {
  const element = document.getElementById('artifact')!;
  const fail = (error: unknown) => { element.textContent = '预览失败 · ' + String(error); };
  window.addEventListener('error', e => fail(e.message));
  try {
    const component = factory(React, name => {
      if (name === 'react') return React;
      throw new Error('预览中无法导入 ' + name);
    }, {});
    createRoot(element, {onUncaughtError:fail}).render(React.createElement(component));
  } catch (error) { fail(error); }
}
