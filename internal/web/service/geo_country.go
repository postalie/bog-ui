package service

import (
	"context"
	"net"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/logger"
)

const (
	hostCountryTTL    = 6 * time.Hour
	hostCountryRetry  = 10 * time.Minute
	hostCountryGeoIP  = "geoip.dat"
	hostLookupTimeout = 3 * time.Second
)

type hostCountry struct {
	code string
	at   time.Time
}

// hostCountries maps a node address or this panel's public IP to its country, read from the
// core's own geoip.dat; a lookup scans the file, so it runs in the background and is kept.
var hostCountries struct {
	sync.Mutex
	byHost  map[string]hostCountry
	queued  map[string]bool
	running bool
}

// HostCountry returns the cached ISO country code of host ("" while unknown) and queues a
// lookup when there is none yet or it went stale.
func HostCountry(host string) string {
	host = normalizeCountryHost(host)
	if _, err := netip.ParseAddr(host); err != nil && !strings.Contains(host, ".") {
		return ""
	}
	hostCountries.Lock()
	defer hostCountries.Unlock()
	entry, ok := hostCountries.byHost[host]
	ttl := hostCountryTTL
	if entry.code == "" {
		ttl = hostCountryRetry
	}
	if !ok || time.Since(entry.at) >= ttl {
		if hostCountries.queued == nil {
			hostCountries.queued = make(map[string]bool)
		}
		hostCountries.queued[host] = true
		if !hostCountries.running {
			hostCountries.running = true
			go refreshHostCountries()
		}
	}
	return entry.code
}

func normalizeCountryHost(host string) string {
	host = strings.TrimSpace(strings.ToLower(host))
	return strings.TrimSuffix(strings.TrimPrefix(host, "["), "]")
}

// refreshHostCountries looks up every queued host at once, so N nodes cost one scan of the file.
func refreshHostCountries() {
	defer func() {
		hostCountries.Lock()
		hostCountries.running = false
		hostCountries.Unlock()
	}()
	hostCountries.Lock()
	hosts := make([]string, 0, len(hostCountries.queued))
	for host := range hostCountries.queued {
		hosts = append(hosts, host)
	}
	hostCountries.queued = nil
	hostCountries.Unlock()

	addrsOf := make(map[string][]netip.Addr, len(hosts))
	var all []netip.Addr
	for _, host := range hosts {
		addrs := resolveCountryHost(host)
		addrsOf[host] = addrs
		all = append(all, addrs...)
	}
	countries, err := assetStore().Countries(hostCountryGeoIP, all)
	if err != nil {
		logger.Debug("host country lookup:", err)
	}

	now := time.Now()
	hostCountries.Lock()
	defer hostCountries.Unlock()
	if hostCountries.byHost == nil {
		hostCountries.byHost = make(map[string]hostCountry)
	}
	for _, host := range hosts {
		code := ""
		for _, addr := range addrsOf[host] {
			if code = strings.ToUpper(countries[addr]); code != "" {
				break
			}
		}
		hostCountries.byHost[host] = hostCountry{code: code, at: now}
	}
}

// resolveCountryHost puts IPv4 first: geoip coverage of IPv6 is thinner.
func resolveCountryHost(host string) []netip.Addr {
	if addr, err := netip.ParseAddr(host); err == nil {
		return []netip.Addr{addr.Unmap()}
	}
	ctx, cancel := context.WithTimeout(context.Background(), hostLookupTimeout)
	defer cancel()
	resolved, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil
	}
	var v4, v6 []netip.Addr
	for _, addr := range resolved {
		if addr = addr.Unmap(); addr.Is4() {
			v4 = append(v4, addr)
		} else {
			v6 = append(v6, addr)
		}
	}
	return append(v4, v6...)
}
