import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open } from './helpers.tsx';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const playToTheEnd = () => {
  for (let step = 0; step < 12; step++) act(() => {
    vi.advanceTimersByTime(1100);
  });
};
const legend = () => screen.getAllByRole('listitem').slice(-5).map((one) => one.textContent);

it('plays both runs with the numbers of the saved trace', async () => {
  await open('#/en/how-it-works');
  expect(legend()[0]).toBe('38Waiting');
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  playToTheEnd();
  expect(legend()).toEqual(['0Waiting', '17Removed by code', '3Fits', '15Rejected', '3Unclear']);
  expect(screen.getByText('$0.0008')).toBeTruthy();
  expect(screen.getByText('11.0 s')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Run it again' }));
  playToTheEnd();
  expect(legend()).toEqual(['0Waiting', '35Removed by code, 18 of them decided in the first run', '0Fits', '2Rejected', '1Unclear']);
  expect(screen.getByRole('button', { name: 'Start over' })).toBeTruthy();
});

it('stops at a step and goes on from there', async () => {
  await open('#/en/how-it-works');
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  act(() => {
    vi.advanceTimersByTime(1100);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  playToTheEnd();
  expect(legend()[0]).toBe('21Waiting');
  expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
});
