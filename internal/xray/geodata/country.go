package geodata

import (
	"errors"
	"net/netip"
)

// ErrNotGeoIP reports a country lookup against a geosite database.
var ErrNotGeoIP = errors.New("geodata file is not a geoip database")

// Countries maps each address to the two-letter category of a geoip database that holds it,
// preferring the most specific CIDR; addresses no country covers are left out.
func (s *Store) Countries(name string, addrs []netip.Addr) (map[netip.Addr]string, error) {
	idx, err := s.index(name)
	if err != nil {
		return nil, err
	}
	if idx.kind != KindIP {
		return nil, ErrNotGeoIP
	}
	found := make(map[netip.Addr]string, len(addrs))
	if len(addrs) == 0 {
		return found, nil
	}
	bits := make(map[netip.Addr]int, len(addrs))

	s.scan.Lock()
	defer s.scan.Unlock()
	// One country's records at a time, so a lookup costs the largest country, not the file.
	for _, category := range idx.categories {
		if !isCountryCode(category.Code) {
			continue
		}
		records, err := readSpans(s.dir, name, idx.spans[category.Code])
		if err != nil {
			return nil, err
		}
		for _, record := range records {
			if _, err := walkEntry(record, func(payload []byte) error {
				prefix, ok, err := cidrPrefix(payload)
				if !ok || err != nil {
					return err
				}
				for _, addr := range addrs {
					if !prefix.Contains(addr) {
						continue
					}
					if best, seen := bits[addr]; seen && prefix.Bits() <= best {
						continue
					}
					found[addr], bits[addr] = category.Code, prefix.Bits()
				}
				return nil
			}); err != nil {
				return nil, err
			}
		}
	}
	return found, nil
}

func isCountryCode(code string) bool {
	return len(code) == 2 && code[0] >= 'a' && code[0] <= 'z' && code[1] >= 'a' && code[1] <= 'z'
}
