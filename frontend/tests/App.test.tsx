import { render, screen } from '@testing-library/react';
import { App } from '../src/App';

describe('App foundation shell', () => {
  it('renders the application heading', () => {
    render(<App />);

    expect(
      screen.getByRole('heading', { level: 1, name: /event ticket booking/i }),
    ).toBeInTheDocument();
  });

  it('renders inside a main landmark container', () => {
    render(<App />);

    expect(screen.getByRole('main')).toBeInTheDocument();
  });
});
