import { Document, Page, StyleSheet, Text, View } from '@react-pdf/renderer';
import type { AdminProperty } from '@texasrenters/shared';

import { navMoment, navStyles as styles } from '../nav-pdf/nav-pdf';
import { exportName, type PropertiesPdfHeading } from './property-export';

/**
 * The Properties list as a PDF (2026-12-03): a landscape page in black on
 * white, as the purchasing PDFs print, with the list's name, what narrowed it,
 * how many it holds and when it was printed, then one row per property.
 *
 * No images, so it renders in the browser from the rows already read; the
 * table's heading repeats on every page and a row is never split across two.
 */

const own = StyleSheet.create({
  summary: { color: '#444444', fontSize: 9.5, lineHeight: 1.35, marginTop: 2 },
});

/** The page's columns, the address on one line. */
const COLUMNS: Array<{ label: string; width: string; right?: boolean; value: (row: AdminProperty) => string }> = [
  { label: 'Property', width: '21%', value: exportName },
  {
    label: 'Address',
    width: '29%',
    value: (row) =>
      [[row.addressLine1, row.addressLine2].filter(Boolean).join(', '), row.city, [row.state, row.postalCode].filter(Boolean).join(' ')]
        .filter(Boolean)
        .join(', '),
  },
  { label: 'Portfolio', width: '16%', value: (row) => row.portfolio?.name ?? 'Unassigned' },
  { label: 'Units', width: '6%', right: true, value: (row) => String(row._count?.units ?? 0) },
  { label: 'Total area', width: '11%', value: (row) => row.totalArea?.label ?? '' },
  { label: 'Inspections', width: '9%', right: true, value: (row) => String(row._count?.inspections ?? 0) },
  { label: 'Occupancy', width: '8%', value: (row) => row.sourceStatus ?? '' },
];

/** "132 properties · Portfolio: Nordway · Printed 12/03/2026, 10:42 AM". */
export function propertiesSummaryLine(count: number, heading: PropertiesPdfHeading) {
  return [`${count.toLocaleString('en-US')} ${count === 1 ? 'property' : 'properties'}`, ...heading.filters, `Printed ${navMoment(heading.printedAt)}`].join(' · ');
}

export function PropertiesDocument({ rows, heading }: { rows: readonly AdminProperty[]; heading: PropertiesPdfHeading }) {
  return (
    <Document title={heading.title}>
      <Page orientation="landscape" size="LETTER" style={styles.page}>
        <View style={styles.top}>
          <View>
            <Text style={styles.title}>{heading.title}</Text>
            <Text style={own.summary}>{propertiesSummaryLine(rows.length, heading)}</Text>
          </View>
        </View>
        <View style={styles.rule} />

        <View fixed style={styles.head}>
          {COLUMNS.map((column) => (
            <Text key={column.label} style={[styles.th, { width: column.width }, column.right ? styles.right : {}]}>
              {column.label}
            </Text>
          ))}
        </View>
        {rows.length ? (
          rows.map((row) => (
            <View key={row.id} style={styles.row} wrap={false}>
              {COLUMNS.map((column) => (
                <Text key={column.label} style={[styles.td, { width: column.width }, column.right ? styles.right : {}]}>
                  {column.value(row)}
                </Text>
              ))}
            </View>
          ))
        ) : (
          <Text style={[styles.td, styles.muted]}>No property matches these filters.</Text>
        )}

        <View fixed style={styles.footer}>
          <Text>{heading.title}</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}
