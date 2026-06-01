CREATE TABLE IF NOT EXISTS buses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  bus_code VARCHAR(100) NOT NULL UNIQUE,
  route_name VARCHAR(255) NOT NULL,
  driver_pin VARCHAR(100) NOT NULL,
  last_latitude DECIMAL(10, 7) NULL,
  last_longitude DECIMAL(10, 7) NULL,
  last_speed DECIMAL(10, 2) NOT NULL DEFAULT 0,
  last_heading DECIMAL(10, 2) NOT NULL DEFAULT 0,
  last_updated_at DATETIME NULL,
  status VARCHAR(50) NOT NULL DEFAULT 'offline'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS route_stops (
  id INT AUTO_INCREMENT PRIMARY KEY,
  bus_id INT NOT NULL,
  stop_code VARCHAR(100) NOT NULL,
  stop_name VARCHAR(255) NOT NULL,
  latitude DECIMAL(10, 7) NOT NULL,
  longitude DECIMAL(10, 7) NOT NULL,
  stop_order INT NOT NULL,
  CONSTRAINT fk_route_stops_bus FOREIGN KEY (bus_id) REFERENCES buses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS location_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  bus_id INT NOT NULL,
  latitude DECIMAL(10, 7) NOT NULL,
  longitude DECIMAL(10, 7) NOT NULL,
  speed DECIMAL(10, 2) NOT NULL DEFAULT 0,
  heading DECIMAL(10, 2) NOT NULL DEFAULT 0,
  recorded_at DATETIME NOT NULL,
  INDEX idx_location_logs_bus_time (bus_id, recorded_at),
  CONSTRAINT fk_location_logs_bus FOREIGN KEY (bus_id) REFERENCES buses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS driver_sessions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  bus_id INT NOT NULL,
  bus_code VARCHAR(100) NOT NULL,
  token VARCHAR(255) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL,
  INDEX idx_driver_sessions_token (token),
  CONSTRAINT fk_driver_sessions_bus FOREIGN KEY (bus_id) REFERENCES buses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO buses (
  bus_code, route_name, driver_pin, last_latitude, last_longitude,
  last_speed, last_heading, last_updated_at, status
)
SELECT 'DEMO-101', 'Sagar City Loop', '1234', 23.8388000, 78.7387000, 0, 0, UTC_TIMESTAMP(), 'ready'
WHERE NOT EXISTS (
  SELECT 1 FROM buses WHERE bus_code = 'DEMO-101'
);

INSERT INTO route_stops (bus_id, stop_code, stop_name, latitude, longitude, stop_order)
SELECT b.id, 'SGR-01', 'Sagar Bus Stand', 23.8388000, 78.7387000, 1
FROM buses b
WHERE b.bus_code = 'DEMO-101'
  AND NOT EXISTS (
    SELECT 1 FROM route_stops rs WHERE rs.bus_id = b.id AND rs.stop_code = 'SGR-01'
  );

INSERT INTO route_stops (bus_id, stop_code, stop_name, latitude, longitude, stop_order)
SELECT b.id, 'SGR-02', 'Teen Batti', 23.8349000, 78.7461000, 2
FROM buses b
WHERE b.bus_code = 'DEMO-101'
  AND NOT EXISTS (
    SELECT 1 FROM route_stops rs WHERE rs.bus_id = b.id AND rs.stop_code = 'SGR-02'
  );

INSERT INTO route_stops (bus_id, stop_code, stop_name, latitude, longitude, stop_order)
SELECT b.id, 'SGR-03', 'Makronia Square', 23.8562000, 78.7584000, 3
FROM buses b
WHERE b.bus_code = 'DEMO-101'
  AND NOT EXISTS (
    SELECT 1 FROM route_stops rs WHERE rs.bus_id = b.id AND rs.stop_code = 'SGR-03'
  );

INSERT INTO route_stops (bus_id, stop_code, stop_name, latitude, longitude, stop_order)
SELECT b.id, 'SGR-04', 'Dr. Harisingh Gour University Gate', 23.8476000, 78.7768000, 4
FROM buses b
WHERE b.bus_code = 'DEMO-101'
  AND NOT EXISTS (
    SELECT 1 FROM route_stops rs WHERE rs.bus_id = b.id AND rs.stop_code = 'SGR-04'
  );
