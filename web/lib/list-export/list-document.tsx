import { Document, Page, StyleSheet, Text, View } from '@react-pdf/renderer';

import { MUTED, navMoment, navStyles as styles } from '../nav-pdf/nav-pdf';
import type { ListNoun, ListPdf, ListPdfHeading } from './list-export';

/**
 * A console list as a PDF (2026-12-03): a landscape page in black on white,
 * as the purchasing PDFs print, with the list's name, what narrowed it, how
 * many it holds and when it was printed, then one row each.
 *
 * No images, so it renders in the browser from the rows already read; the
 * table's heading repeats on every page and a row is never split across two.
 */

const own = StyleSheet.create({
  summary: { color: MUTED, fontSize: 9.5, lineHeight: 1.35, marginTop: 2 },
});

/** "132 properties · Portfolio: Nordway · Printed 12/03/2026, 10:42 AM". */
export function listSummaryLine(count: number, noun: ListNoun, heading: ListPdfHeading) {
  return [`${count.toLocaleString('en-US')} ${count === 1 ? noun.one : noun.many}`, ...heading.filters, `Printed ${navMoment(heading.printedAt)}`].join(' · ');
}

export function ListDocument<T>({ rows, columns, heading, noun, rowKey }: ListPdf<T>) {
  return (
    <Document title={heading.title}>
      <Page orientation="landscape" size="LETTER" style={styles.page}>
        <View style={styles.top}>
          <View>
            <Text style={styles.title}>{heading.title}</Text>
            <Text style={own.summary}>{listSummaryLine(rows.length, noun, heading)}</Text>
          </View>
        </View>
        <View style={styles.rule} />

        <View fixed style={styles.head}>
          {columns.map((column) => (
            <Text key={column.label} style={[styles.th, { width: column.width }, column.right ? styles.right : {}]}>
              {column.label}
            </Text>
          ))}
        </View>
        {rows.length ? (
          rows.map((row) => (
            <View key={rowKey(row)} style={styles.row} wrap={false}>
              {columns.map((column) => (
                <Text key={column.label} style={[styles.td, { width: column.width }, column.right ? styles.right : {}]}>
                  {column.value(row)}
                </Text>
              ))}
            </View>
          ))
        ) : (
          <Text style={[styles.td, styles.muted]}>Nothing matches these filters.</Text>
        )}

        <View fixed style={styles.footer}>
          <Text>{heading.title}</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}
