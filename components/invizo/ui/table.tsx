"use client";

import { TableBox } from "./table-box";

export type TableColumn<T> = {
  key: string;
  label: React.ReactNode;
  render?: (row: T, rowIndex: number) => React.ReactNode;
};

export function Table<T extends object>({ columns, data, rowKey }: { columns: TableColumn<T>[]; data: T[]; rowKey: keyof T }) {
  return (
    <TableBox>
      <table className="shell-table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} scope="col">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((row, index) => (
            <tr key={String(row[rowKey])}>
              {columns.map((column) => (
                <td key={column.key}>
                  {column.render ? column.render(row, index) : ((row as Record<string, React.ReactNode>)[column.key] ?? "")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableBox>
  );
}
