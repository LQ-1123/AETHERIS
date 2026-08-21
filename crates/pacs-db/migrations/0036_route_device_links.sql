-- Link an outbound Router destination to the institution-scoped device identity
-- when both records describe the same physical DICOM peer. The link is optional:
-- pure outbound targets (archives, STOW services, AI gateways) remain valid.
ALTER TABLE dicom_devices
    ADD CONSTRAINT dicom_devices_institution_id_id_key UNIQUE (institution_id, id);

ALTER TABLE dicom_route_destinations
    ADD COLUMN device_fk UUID;

ALTER TABLE dicom_route_destinations
    ADD CONSTRAINT dicom_route_destinations_device_fk
        FOREIGN KEY (institution_id, device_fk)
        REFERENCES dicom_devices (institution_id, id)
        ON DELETE SET NULL;

CREATE INDEX dicom_route_destinations_device_idx
    ON dicom_route_destinations (institution_id, device_fk)
    WHERE device_fk IS NOT NULL;
