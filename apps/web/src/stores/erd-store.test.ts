import { beforeEach, describe, expect, it } from 'vitest';
import { useErdStore } from './erd-store';

const trail = () => useErdStore.getState().trail;
const visit = useErdStore.getState().visit;

describe('erd trail', () => {
  beforeEach(() => visit('Orders', 'c:db', 'restart'));

  it('appends tables walked to, repeats included', () => {
    visit('OrderItems', 'c:db', 'step');
    visit('Orders', 'c:db', 'step');
    expect(trail()).toEqual(['Orders', 'OrderItems', 'Orders']);
    visit('Orders', 'c:db', 'step');
    expect(trail()).toHaveLength(3);
  });

  it('steps back to the last visit when the URL changes', () => {
    visit('OrderItems', 'c:db', 'step');
    visit('Orders', 'c:db', 'step');
    visit('OrderItems', 'c:db', 'jump');
    expect(trail()).toEqual(['Orders', 'OrderItems']);
    visit('Tags', 'c:db', 'jump');
    expect(trail()).toEqual(['Tags']);
  });

  it('starts again for another database', () => {
    visit('OrderItems', 'c:other', 'step');
    expect(trail()).toEqual(['OrderItems']);
  });

  it('truncates to a breadcrumb', () => {
    visit('OrderItems', 'c:db', 'step');
    visit('Contacts', 'c:db', 'step');
    useErdStore.getState().truncateTrail(2);
    expect(trail()).toEqual(['Orders', 'OrderItems']);
  });
});
