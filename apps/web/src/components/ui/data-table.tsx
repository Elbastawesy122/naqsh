// Reusable data table (F4). Presentational and hook-free: modules pass rows from TanStack Query,
// column definitions, and (optionally) controlled sorting and pagination matching the F1 `Page`
// contract. Loading, error and empty states are built in. RTL: the first column is at the inline
// start (right), numeric columns use `align: 'end'`.
import type { ReactNode } from 'react';

import { isApiError } from '@/lib/api';
import { cn } from '@/lib/utils';

import { Button } from './button';
import {
  AlertIcon,
  ChevronDownIcon,
  ChevronEndIcon,
  ChevronStartIcon,
  ChevronUpIcon,
  SortIcon,
} from './icons';
import { Skeleton } from './skeleton';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './table';

export interface DataTableColumn<Row> {
  readonly id: string;
  readonly header: ReactNode;
  readonly cell: (row: Row) => ReactNode;
  readonly align?: 'start' | 'center' | 'end';
  readonly sortable?: boolean;
  readonly className?: string;
}

export type SortDirection = 'asc' | 'desc';
export interface DataTableSort {
  readonly columnId: string;
  readonly direction: SortDirection;
}

export interface DataTablePagination {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly onPageChange: (page: number) => void;
}

export interface DataTableProps<Row> {
  readonly columns: readonly DataTableColumn<Row>[];
  readonly rows: readonly Row[] | undefined;
  readonly getRowId: (row: Row) => string;
  /** Accessible table name (rendered as the caption). */
  readonly caption: string;
  readonly isLoading?: boolean;
  readonly error?: unknown;
  readonly emptyMessage?: string;
  readonly sort?: DataTableSort;
  readonly onSortChange?: (sort: DataTableSort) => void;
  readonly pagination?: DataTablePagination;
  readonly className?: string;
}

const ALIGN = { start: 'text-start', center: 'text-center', end: 'text-end' } as const;
const SKELETON_ROWS = 5;

function SortButton({
  label,
  active,
  direction,
  onClick,
}: {
  label: ReactNode;
  active: boolean;
  direction: SortDirection;
  onClick: () => void;
}) {
  const Icon = !active ? SortIcon : direction === 'asc' ? ChevronUpIcon : ChevronDownIcon;
  return (
    <button
      type="button"
      onClick={onClick}
      className="-mx-1 inline-flex items-center gap-1 rounded px-1 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {label}
      <Icon className="size-3.5" />
    </button>
  );
}

export function DataTable<Row>({
  columns,
  rows,
  getRowId,
  caption,
  isLoading = false,
  error,
  emptyMessage = 'لا توجد بيانات لعرضها.',
  sort,
  onSortChange,
  pagination,
  className,
}: DataTableProps<Row>) {
  const colSpan = columns.length;
  let body: ReactNode;

  if (isLoading) {
    body = Array.from({ length: SKELETON_ROWS }, (_, index) => (
      <TableRow key={`skeleton-${String(index)}`} aria-hidden="true">
        {columns.map((column) => (
          <TableCell key={column.id}>
            <Skeleton className="h-4 w-full max-w-32" />
          </TableCell>
        ))}
      </TableRow>
    ));
  } else if (error != null) {
    const message = isApiError(error) ? error.userMessage : 'تعذّر تحميل البيانات.';
    body = (
      <TableRow>
        <TableCell colSpan={colSpan} className="py-8 text-center text-destructive">
          <span role="alert" className="inline-flex items-center gap-2">
            <AlertIcon className="size-4" />
            {message}
          </span>
        </TableCell>
      </TableRow>
    );
  } else if (rows === undefined || rows.length === 0) {
    body = (
      <TableRow>
        <TableCell colSpan={colSpan} className="py-8 text-center text-muted-foreground">
          {emptyMessage}
        </TableCell>
      </TableRow>
    );
  } else {
    body = rows.map((row) => (
      <TableRow key={getRowId(row)}>
        {columns.map((column) => (
          <TableCell
            key={column.id}
            className={cn(ALIGN[column.align ?? 'start'], column.className)}
          >
            {column.cell(row)}
          </TableCell>
        ))}
      </TableRow>
    ));
  }

  const totalPages = pagination
    ? Math.max(1, Math.ceil(pagination.total / pagination.pageSize))
    : 1;

  return (
    <div data-slot="data-table" className={cn('grid min-w-0 grid-cols-1 gap-3', className)}>
      <div className="rounded-md border">
        <Table aria-busy={isLoading}>
          <TableCaption className="sr-only">{caption}</TableCaption>
          <TableHeader>
            <TableRow>
              {columns.map((column) => {
                const active = sort?.columnId === column.id;
                const direction: SortDirection = active ? sort.direction : 'asc';
                const sortable = column.sortable === true && onSortChange !== undefined;
                return (
                  <TableHead
                    key={column.id}
                    scope="col"
                    className={ALIGN[column.align ?? 'start']}
                    aria-sort={
                      sortable
                        ? active
                          ? direction === 'asc'
                            ? 'ascending'
                            : 'descending'
                          : 'none'
                        : undefined
                    }
                  >
                    {sortable ? (
                      <SortButton
                        label={column.header}
                        active={active}
                        direction={direction}
                        onClick={() => {
                          onSortChange({
                            columnId: column.id,
                            direction: active && direction === 'asc' ? 'desc' : 'asc',
                          });
                        }}
                      />
                    ) : (
                      column.header
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>{body}</TableBody>
        </Table>
      </div>

      {pagination && pagination.total > 0 && (
        <nav
          aria-label="التنقل بين الصفحات"
          className="flex flex-wrap items-center justify-between gap-2 text-sm"
        >
          <span className="text-muted-foreground">
            صفحة <bdi>{pagination.page}</bdi> من <bdi>{totalPages}</bdi> ·{' '}
            <bdi>{pagination.total}</bdi> سجل
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={pagination.page <= 1}
              onClick={() => {
                pagination.onPageChange(pagination.page - 1);
              }}
            >
              <ChevronStartIcon />
              السابق
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={pagination.page >= totalPages}
              onClick={() => {
                pagination.onPageChange(pagination.page + 1);
              }}
            >
              التالي
              <ChevronEndIcon />
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
