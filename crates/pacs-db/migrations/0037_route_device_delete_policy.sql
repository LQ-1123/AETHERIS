-- PostgreSQL 14 applies ON DELETE SET NULL to every column in a composite
-- foreign key. That would also clear the non-null institution_id column.
-- Keep deletion explicit: administrators must unlink destinations before a
-- device can be physically removed.
ALTER TABLE dicom_route_destinations
    DROP CONSTRAINT dicom_route_destinations_device_fk;

ALTER TABLE dicom_route_destinations
    ADD CONSTRAINT dicom_route_destinations_device_fk
        FOREIGN KEY (institution_id, device_fk)
        REFERENCES dicom_devices (institution_id, id)
        ON DELETE RESTRICT;
