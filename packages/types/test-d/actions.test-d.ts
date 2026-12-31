import type {ActionSequence, PauseAction} from '@appium/types';
import {expectAssignable, expectNotAssignable} from 'tsd';

expectAssignable<PauseAction>({type: 'pause'});
expectAssignable<PauseAction>({type: 'pause', duration: 0});
expectNotAssignable<PauseAction>({type: 'pause', duration: '100'});
expectNotAssignable<PauseAction>({type: 'pause', duration: null});

for (const type of ['none', 'key', 'pointer', 'wheel'] as const) {
  expectAssignable<ActionSequence>({type, id: 'source', actions: [{type: 'pause'}]});
}
