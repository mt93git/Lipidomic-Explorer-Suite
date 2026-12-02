import { expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { checkpointNexo, putCheckpoint } from '../../mock/checkpointStore';
import { setNexoStyle, validateNexo, type NexoStyle } from '../../state/nexo';
import PlotEditor from './PlotEditor';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (v: unknown) => [typeof v === 'function' ? v() : v, () => {}], useCallback: (fn: unknown) => fn }));
function checkbox(node: ReactElement<any> | ReactElement<any>[] | undefined): ReactElement<any> | undefined {
  if (Array.isArray(node)) return node.map(checkbox).find(Boolean);
  if (!node?.props) return;
  return node.props['aria-label'] === "Connect each patient's visits" ? node : checkbox(node.props.children);
}

it('opens with visits off, saves the Style checkbox on its card and reopens it checked', async () => {
  vi.stubGlobal('sessionStorage', {setItem: () => {}});
  try {
    const id='results_dashboard-plot_pca', figure={data:[{type:'scatter',mode:'markers',x:[1],y:[2]}],layout:{}};
    let nexo=validateNexo(undefined);
    const draw=(canConnectVisits:boolean)=>PlotEditor({canConnectVisits,figure,traces:figure.data,legendGroups:[],editor:{},
      nexoStyle:nexo.nodes[id]?.style,onNexoStyle:(style:NexoStyle)=>{nexo=setNexoStyle(id,style).apply({nodes:[],nexo}).nexo!;},
      onUndo:vi.fn(),onRedo:vi.fn(),onChange:vi.fn(),onReset:vi.fn(),onPreset:vi.fn()});
    expect(renderToStaticMarkup(draw(false))).not.toContain('Connect each patient');
    const toggle=checkbox(draw(true))!;
    expect(toggle.props.checked).toBe(false);
    toggle.props.onChange({target:{checked:true}});
    const saved=await putCheckpoint('Synthetic visits',{nodes:[]},nexo);
    nexo=validateNexo(checkpointNexo(saved.id),[id]);
    expect(checkbox(draw(true))?.props.checked).toBe(true);
    checkbox(draw(true))!.props.onChange({target:{checked:false}});
    expect(nexo.nodes[id]?.style?.connectPatientVisits).toBeUndefined();
  } finally {vi.unstubAllGlobals();}
});
