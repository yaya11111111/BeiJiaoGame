import { expect } from 'vitest';
import type { LevelRuntime } from '../assets/scripts/level/LevelRuntime';

/** 按真实导航收集六板，保留工具以供检修。 */
export function collectL06(runtime: LevelRuntime): void {
  runtime.switchView('B');
  for (const id of ['hs_b_corridor','hs_b_corridor_prep','hs_b_prep_comic','hs_b_prep_site','hs_b_prep_drawer','hs_b_take_screwdriver']) {
    expect(runtime.click(id).ok, id).toBe(true);
  }
  runtime.goToScene('prep'); runtime.goToScene('corridor');
  for (const id of ['hs_b_corridor_trial','hs_b_trial_recovery','hs_b_trial_full','hs_b_trial_rack']) expect(runtime.click(id).ok,id).toBe(true);
  runtime.selectItem('screwdriver'); expect(runtime.click('hs_b_rack_unscrew').ok).toBe(true);
  for (const id of ['hs_b_removed_route','hs_b_removed_station']) expect(runtime.click(id).ok,id).toBe(true);
  runtime.goToScene('corridor'); runtime.goToScene('hall'); runtime.switchView('A');
}

export function installL07(runtime: LevelRuntime): void {
  runtime.switchView('B');
  for (const id of ['hs_b_enter_train','hs_b_next_carriage','hs_b_take_shaft']) expect(runtime.click(id).ok,id).toBe(true);
  runtime.goToScene('general'); runtime.selectItem('c_shaft');
  expect(runtime.click('hs_b_install_shaft').ok).toBe(true);
  runtime.switchView('A');
}
