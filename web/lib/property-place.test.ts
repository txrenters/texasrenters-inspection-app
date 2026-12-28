import type { PropertyPosition } from '@texasrenters/shared';
import { describe, expect, it } from 'vitest';

import { openingView, parsePlace, placeText } from './property-place';

describe('reading a latitude and longitude', () => {
  it('takes them as Google Maps copies them', () => {
    expect(parsePlace('29.76043, -95.3698')).toEqual({ latitude: 29.76043, longitude: -95.3698 });
    expect(parsePlace('(29.760427123456, -95.369804123456)')).toEqual({
      latitude: 29.760427123456,
      longitude: -95.369804123456,
    });
  });

  it('takes them with a space or a degree sign between, as they are often written', () => {
    expect(parsePlace(' 29.7604 -95.3698 ')).toEqual({ latitude: 29.7604, longitude: -95.3698 });
    expect(parsePlace('29.7604°, -95.3698°')).toEqual({ latitude: 29.7604, longitude: -95.3698 });
  });

  it('is nothing until both numbers are precise enough to be a house', () => {
    // Every one of these is somebody still typing, or a place kilometres wide.
    for (const text of ['', '29.7604', '29.7604,', '29.7604, -95', '29.76, -95.37', '100 Example Way', '29.7604, -95.3698, 5'])
      expect(parsePlace(text)).toBeNull();
  });

  it('writes a place so that it reads back as itself', () => {
    const place = { latitude: 29.8, longitude: -95.183 };
    expect(placeText(place)).toBe('29.800000, -95.183000');
    expect(parsePlace(placeText(place))).toEqual(place);
  });
});

describe('where the map opens', () => {
  const other = (latitude: number, longitude: number, over: Partial<PropertyPosition> = {}) =>
    ({ id: `${latitude}`, latitude, longitude, city: 'Testville', postalCode: '77044', ...over }) as PropertyPosition;
  const property = { postalCode: '77044-0102', city: 'Testville' };

  it('is on the property, where it already has a place', () => {
    expect(openingView(property, { latitude: 29.9, longitude: -95.1 }, [other(29.8, -95.2)])).toEqual({
      latitude: 29.9,
      longitude: -95.1,
      zoom: 17,
    });
  });

  it('is among our own properties in its ZIP code, then its city, then Houston', () => {
    const inZip = [other(29.8, -95.2), other(29.9, -95.1)];
    const inCity = other(30.2, -95.5, { postalCode: '77002' });

    const near = openingView(property, null, [...inZip, inCity]);
    expect(near.latitude).toBeCloseTo(29.85);
    expect(near.longitude).toBeCloseTo(-95.15);
    expect(near.zoom).toBe(13);
    expect(openingView(property, null, [inCity])).toEqual({ latitude: 30.2, longitude: -95.5, zoom: 11 });
    expect(openingView({ postalCode: null, city: null } as never, null, [inCity]).zoom).toBe(9);
  });
});
