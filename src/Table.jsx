const SEATS = ['#C8371F', '#1F6F78', '#F7D9E3', '#C8371F', '#1F6F78', '#F7D9E3', '#C8371F'];

// A shared table seen from above. The one empty chair is filled when someone signs in.
export default function Table({ name }) {
  return (
    <svg viewBox="-200 -200 400 400" aria-hidden="true">
      <circle r="108" fill="#fff" />
      {SEATS.map((color, index) => (
        <g key={index} transform={`rotate(${(index + 1) * 45})`}>
          <rect x="-34" y="-176" width="68" height="52" rx="18" fill="#3B1740" />
          <circle cy="-142" r="25" fill={color} />
          <circle cy="-82" r="13" fill="#F6B73C" />
        </g>
      ))}
      <g className={name ? 'seat seat-taken' : 'seat'}>
        <rect x="-34" y="-176" width="68" height="52" rx="18" fill={name ? '#3B1740' : 'none'} stroke="#3B1740" strokeWidth="5" />
        {name && (
          <>
            <circle cy="-142" r="25" fill="#fff" />
            <text y="-133" textAnchor="middle" fill="#3B1740" fontSize="26" fontWeight="700">
              {[...name][0].toUpperCase()}
            </text>
          </>
        )}
      </g>
    </svg>
  );
}
