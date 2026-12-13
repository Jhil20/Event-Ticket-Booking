import { buildPaginationItems } from '../src/utils/pagination';

describe('buildPaginationItems', () => {
  it('returns all page numbers when totalPages <= 7', () => {
    expect(buildPaginationItems(1, 1)).toEqual([1]);
    expect(buildPaginationItems(2, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(buildPaginationItems(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('returns compact ellipsis items when totalPages > 7', () => {
    expect(buildPaginationItems(1, 12)).toEqual([1, 2, 3, 'ellipsis', 12]);
    expect(buildPaginationItems(6, 12)).toEqual([1, 'ellipsis', 5, 6, 7, 'ellipsis', 12]);
    expect(buildPaginationItems(12, 12)).toEqual([1, 'ellipsis', 10, 11, 12]);
  });
});
